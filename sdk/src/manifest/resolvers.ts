import { MANIFEST_LIMITS } from './model.ts';
import { canonicalCid } from './codec.ts';
import { isLoopback } from './loopback.ts';
import {
  verifyCidBytes,
  type ManifestCidResolver,
  type ManifestFetchLike,
  type ManifestFetchResponse,
} from './fetch.ts';

const DEFAULT_TIMEOUT_MS = 10_000;
const TIMEOUT_MESSAGE = 'Manifest gateway fetch timed out';

export interface GatewayCidResolverOptions {
  /** Gateway base URL. The CID (and optional fixed path) is appended to it. */
  gateway: string;
  fetch?: ManifestFetchLike;
  timeoutMs?: number;
  /** Hard response bound; defaults to the manifest block limit. */
  maxBytes?: number;
}

function fail(message: string): never {
  throw new Error(message);
}

function positiveLimit(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) fail(label);
  return value;
}

function normalizeTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value <= 0) fail('Manifest gateway timeout is invalid');
  return value;
}

function normalizeGateway(value: string): { base: string; origin: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('Manifest gateway URL is invalid');
  }
  if (url.username || url.password || url.search || url.hash) {
    fail('Manifest gateway URL is invalid');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    fail('Manifest gateway must use HTTPS or loopback HTTP');
  }
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return { base: `${url.origin}${pathname}`, origin: url.origin };
}

function gatewayUrl(base: string, cid: string): string {
  try {
    return new URL(cid, base).href;
  } catch {
    fail('Manifest gateway URL is invalid');
  }
}

function checkContentLength(response: ManifestFetchResponse, maxBytes: number): void {
  const declared = response.headers.get('content-length');
  if (declared === null) return;
  const length = Number(declared);
  if (!Number.isSafeInteger(length) || length < 0) fail('Manifest gateway content length is invalid');
  if (length > maxBytes) fail('Manifest gateway response is too large');
}

async function readBounded(response: ManifestFetchResponse, maxBytes: number): Promise<Uint8Array> {
  checkContentLength(response, maxBytes);
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail('Manifest gateway response body is invalid');
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        fail('Manifest gateway response is too large');
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.length > maxBytes) fail('Manifest gateway response is too large');
  return buffer;
}

async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(TIMEOUT_MESSAGE));
      reject(new Error(TIMEOUT_MESSAGE));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } catch (error) {
    if (controller.signal.aborted) fail(TIMEOUT_MESSAGE);
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Thin browser-safe fetch adapter for `ManifestFetchLike`. Redirects are always
 * requested manually; callers must reject 3xx responses and cross-origin final
 * URLs. No other policy is applied here.
 */
export function createHttpFetch(fetcher: typeof globalThis.fetch = globalThis.fetch): ManifestFetchLike {
  if (typeof fetcher !== 'function') fail('Manifest fetch implementation is not configured');
  return async (url, init) => {
    const response = await fetcher(url, {
      headers: init.headers,
      redirect: 'manual',
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    });
    return response as unknown as ManifestFetchResponse;
  };
}

/**
 * Caller-configured gateway CID resolver. HTTPS (or loopback HTTP) only, no
 * redirects, bounded by `maxBytes`, and timed out on the whole retrieval.
 * Returned bytes are checked against the requested CID multihash. Paths under
 * ENSIP-7 content roots need a trustless UnixFS resolver; an HTTP gateway's
 * path response alone cannot prove inclusion under the content root.
 */
export function createGatewayCidResolver(options: GatewayCidResolverOptions): ManifestCidResolver {
  if (!options || typeof options.gateway !== 'string') {
    fail('Manifest gateway URL is invalid');
  }
  const { base, origin } = normalizeGateway(options.gateway);
  const fetcher = options.fetch ?? createHttpFetch();
  const timeoutMs = normalizeTimeout(options.timeoutMs);
  const maxBytes = positiveLimit(
    options.maxBytes,
    MANIFEST_LIMITS.otherBlockBytes,
    'Manifest gateway byte limit',
  );

  return async (cidValue, path) => {
    const cid = canonicalCid(cidValue);
    if (path !== undefined) {
      fail('Manifest gateway cannot verify a path under a content root');
    }
    const url = gatewayUrl(base, cid);
    const bytes = await withTimeout(async (signal) => {
      const response = await fetcher(url, { headers: {}, redirect: 'manual', signal });
      if (response.redirected === true) fail('Manifest gateway redirects are not allowed');
      if (response.status !== 200) {
        fail(response.status >= 300 && response.status < 400
          ? 'Manifest gateway redirects are not allowed'
          : 'Manifest gateway response status is not 200');
      }
      if (response.url !== undefined && response.url !== '') {
        let finalUrl: URL;
        try {
          finalUrl = new URL(response.url);
        } catch {
          fail('Manifest gateway response URL is invalid');
        }
        if (finalUrl.origin !== origin) fail('Manifest gateway redirects are not allowed');
      }
      return readBounded(response, maxBytes);
    }, timeoutMs);

    if (path === undefined) verifyCidBytes(cid, bytes);
    return bytes;
  };
}
