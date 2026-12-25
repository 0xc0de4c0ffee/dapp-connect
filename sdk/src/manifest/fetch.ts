import { sha256 } from '@noble/hashes/sha2.js';
import { DAG_CBOR_CODEC, parseCid } from '../ipld/cid.ts';
import { canonicalCid } from './value.ts';
import { decodeManifestValue } from './decode.ts';
import type { ManifestCidLocation, ManifestLocation } from './discovery.ts';
import { isLoopback } from './loopback.ts';
import {
  MANIFEST_LIMITS,
  type ManifestEnvelope,
  type ManifestRoot,
} from './model.ts';
import { parseManifestEnvelope, parseManifestRoot } from './parse.ts';
import { verifyManifestSignatures, type Erc1271Verifier } from './signature.ts';

export const MANIFEST_ACCEPT =
  'application/vnd.ercx.manifest+cbor, application/cbor';

export const MANIFEST_MEDIA_TYPES = [
  'application/vnd.ercx.manifest+cbor',
  'application/cbor',
] as const;

export type ManifestMediaType = (typeof MANIFEST_MEDIA_TYPES)[number];

export interface ManifestFetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  redirected?: boolean;
  url?: string;
  /** Required for bounded reads; responses without a stream are rejected. */
  body?: ReadableStream<Uint8Array> | null;
  /** Kept for Fetch Response compatibility; bounded reads never call it. */
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ManifestFetchInit {
  headers: Record<string, string>;
  redirect: 'manual';
  signal?: AbortSignal;
}

export type ManifestFetchLike = (url: string, init: ManifestFetchInit) => Promise<ManifestFetchResponse>;

export interface ManifestBlock {
  bytes: Uint8Array;
  /** Optional media type reported by the CID resolver. */
  mediaType?: string;
}

/**
 * Resolve a CID (and optional fixed path) from a local block exchange or a
 * caller-configured gateway. Implementations should verify multihashes before
 * returning bytes.
 */
export type ManifestCidResolver = (
  cid: string,
  path?: readonly string[],
) => Promise<Uint8Array | ManifestBlock>;

export interface ManifestFetchOptions {
  fetch?: ManifestFetchLike;
  cidResolver?: ManifestCidResolver;
  erc1271?: Erc1271Verifier;
  timeoutMs?: number;
  maxEnvelopeBytes?: number;
  maxRootBytes?: number;
}

export interface FetchedManifest {
  envelope: ManifestEnvelope;
  root: ManifestRoot;
  mediaType: ManifestMediaType;
  /** Present only when the envelope CID itself was requested and verified. */
  envelopeCid?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MEDIA_TYPES = new Set<string>(MANIFEST_MEDIA_TYPES);

function fail(message: string): never {
  throw new Error(message);
}

function validateHttpUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('Manifest URL is invalid');
  }
  if (url.username || url.password || url.search || url.hash) fail('Manifest URL is invalid');
  // URL parsing already removes literal dot segments; reject an encoded or
  // repeatedly encoded traversal that a gateway could decode later.
  let decodedPath = url.pathname;
  for (let pass = 0; pass <= url.pathname.length; pass++) {
    const next = decodedPath.replace(/%25/gi, '%')
      .replace(/%2e/gi, '.').replace(/%2f/gi, '/').replace(/%5c/gi, '\\');
    if (next === decodedPath) break;
    decodedPath = next;
  }
  if (decodedPath.split(/[\\/]+/).some((segment) => segment === '.' || segment === '..')) {
    fail('Manifest URL must not contain path traversal');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    fail('Manifest URL must use HTTPS or loopback HTTP');
  }
}

function positiveLimit(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${label} is invalid`);
  return Math.min(value, fallback);
}

function normalizeTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value <= 0) fail('Manifest fetch timeout is invalid');
  return value;
}

function parseMediaType(value: string | null): ManifestMediaType {
  if (value === null) fail('Manifest response media type is missing');
  const mediaType = value.split(';', 1)[0]!.trim().toLowerCase();
  if (!MEDIA_TYPES.has(mediaType)) fail('Manifest response media type is not accepted');
  return mediaType as ManifestMediaType;
}

export function verifyCidBytes(cid: string, bytes: Uint8Array, codec?: number): void {
  let parsed: { codec: number; digest: Uint8Array };
  try {
    parsed = parseCid(cid);
  } catch {
    fail('Manifest CID is invalid');
  }
  if (codec !== undefined && parsed.codec !== codec) fail('Manifest CID codec is unsupported');
  const digest = sha256(bytes);
  if (digest.length !== parsed.digest.length) fail('Manifest CID does not match content');
  for (let index = 0; index < digest.length; index++) {
    if (digest[index] !== parsed.digest[index]) fail('Manifest CID does not match content');
  }
}

async function readBounded(
  response: ManifestFetchResponse,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) fail('Manifest content length is invalid');
    if (length > maxBytes) fail('Manifest response is too large');
  }

  if (!response.body) fail('Manifest response body is missing');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail('Manifest response body is invalid');
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        fail('Manifest response is too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function envelopeFromBytes(bytes: Uint8Array): ManifestEnvelope {
  return parseManifestEnvelope(decodeManifestValue(bytes));
}

async function resolveCidBytes(
  cid: string,
  options: ManifestFetchOptions,
): Promise<Uint8Array | ManifestBlock> {
  const resolver = options.cidResolver;
  if (!resolver) fail('Manifest CID resolver is not configured');
  const pending = resolver(cid);
  const timeout = normalizeTimeout(options.timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timed = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Manifest CID retrieval timed out')), timeout);
  });
  try {
    return await Promise.race([pending, timed]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function blockBytes(block: Uint8Array | ManifestBlock): { bytes: Uint8Array; mediaType?: string } {
  if (block instanceof Uint8Array) return { bytes: block };
  if (!block || !(block.bytes instanceof Uint8Array)) fail('Manifest CID response is invalid');
  return block.mediaType === undefined
    ? { bytes: block.bytes }
    : { bytes: block.bytes, mediaType: block.mediaType };
}

function representationMediaType(block: { bytes: Uint8Array; mediaType?: string }): ManifestMediaType {
  return block.mediaType === undefined
    ? 'application/vnd.ercx.manifest+cbor'
    : parseMediaType(block.mediaType);
}

async function fetchRoot(
  cid: string,
  options: ManifestFetchOptions,
): Promise<ManifestRoot> {
  const maxRootBytes = positiveLimit(options.maxRootBytes, MANIFEST_LIMITS.rootBytes, 'Manifest root byte limit');
  let codec: number;
  try {
    codec = parseCid(cid).codec;
  } catch {
    fail('Manifest CID is invalid');
  }
  if (codec !== DAG_CBOR_CODEC) fail('Manifest root CID codec is unsupported');
  const block = blockBytes(await resolveCidBytes(cid, options));
  if (block.bytes.length > maxRootBytes) fail('Manifest root is too large');
  verifyCidBytes(cid, block.bytes, codec);
  // Exact fetched bytes under the declared codec are authoritative; the root
  // is never re-encoded for verification.
  return parseManifestRoot(decodeManifestValue(block.bytes));
}

async function parseRepresentation(
  bytes: Uint8Array,
  mediaType: ManifestMediaType,
  options: ManifestFetchOptions,
): Promise<FetchedManifest> {
  const envelope = envelopeFromBytes(bytes);
  if (envelope.signatures && envelope.signatures.length > 0) {
    await verifyManifestSignatures(
      envelope,
      envelope.root['/'],
      options.erc1271 === undefined ? {} : { erc1271: options.erc1271 },
    );
  }
  const root = await fetchRoot(envelope.root['/'], options);
  return { envelope, root, mediaType };
}

/** Retrieve and validate a bounded HTTP manifest response. */
export async function fetchManifestHttp(
  url: string,
  options: ManifestFetchOptions = {},
): Promise<FetchedManifest> {
  validateHttpUrl(url);
  const fetcher = options.fetch ?? (globalThis.fetch as unknown as ManifestFetchLike | undefined);
  if (!fetcher) fail('Manifest fetcher is not configured');
  const maxEnvelopeBytes = positiveLimit(
    options.maxEnvelopeBytes,
    MANIFEST_LIMITS.envelopeBytes,
    'Manifest envelope byte limit',
  );
  const timeout = normalizeTimeout(options.timeoutMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Manifest fetch timed out')), timeout);

  try {
    let response: ManifestFetchResponse;
    try {
      response = await fetcher(url, {
        headers: { accept: MANIFEST_ACCEPT },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) fail('Manifest fetch timed out');
      throw error;
    }

    if (response.redirected === true) fail('Manifest redirects are not allowed');
    if (response.status !== 200) fail('Manifest response status is not 200');
    if (response.url !== undefined && response.url !== '') {
      let finalUrl: URL;
      try {
        finalUrl = new URL(response.url);
      } catch {
        fail('Manifest response URL is invalid');
      }
      if (finalUrl.origin !== new URL(url).origin) fail('Manifest redirects are not allowed');
    }
    const mediaType = parseMediaType(response.headers.get('content-type'));
    const bytes = await readBounded(response, maxEnvelopeBytes);
    return await parseRepresentation(bytes, mediaType, options);
  } catch (error) {
    if (controller.signal.aborted) fail('Manifest fetch timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retrieve a manifest envelope by CID. Content-root paths are not supported:
 * there is no verified inclusion-proof traversal.
 */
export async function fetchManifestCid(
  location: Pick<ManifestCidLocation, 'cid'>,
  options: ManifestFetchOptions = {},
): Promise<FetchedManifest> {
  let cid: string;
  try {
    cid = canonicalCid(location.cid);
  } catch {
    fail('Manifest CID is invalid');
  }
  const maxEnvelopeBytes = positiveLimit(
    options.maxEnvelopeBytes,
    MANIFEST_LIMITS.envelopeBytes,
    'Manifest envelope byte limit',
  );
  const block = blockBytes(await resolveCidBytes(cid, options));
  if (block.bytes.length > maxEnvelopeBytes) fail('Manifest envelope is too large');
  verifyCidBytes(cid, block.bytes, DAG_CBOR_CODEC);
  const mediaType = representationMediaType(block);
  const result = await parseRepresentation(block.bytes, mediaType, options);
  return { ...result, envelopeCid: cid };
}

/** Retrieve exactly one already-selected location. */
export async function fetchManifest(
  location: ManifestLocation,
  options: ManifestFetchOptions = {},
): Promise<FetchedManifest> {
  return location.kind === 'cid'
    ? fetchManifestCid(location, options)
    : fetchManifestHttp(location.url, options);
}
