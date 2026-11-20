import { DAG_CBOR_CODEC, cidBase32, createCid } from '../ipld/cid.ts';
import {
  canonicalCid,
  encodeDagCbor,
  isLink,
  parseCanonicalJson,
  utf8Length,
  type Link,
} from './codec.ts';
import { isLoopback } from './loopback.ts';

export type Cid = string;
export type Hex64 = string;
export type Hex128 = string;
export type Address = `0x${string}`;
export type MethodName = string;

export interface BlockInfo {
  size: number;
  mediaType: string;
  description?: string;
  [key: string]: unknown;
}

export type Signature =
  | { type: 'nostr'; signer: Hex64; signature: Hex128 }
  | { type: 'ethereum'; signer: Address; signature: `0x${string}`; chainId?: number };

export interface Maintainer {
  name?: string;
  url?: string;
  nostr?: Hex64;
  nip05?: string;
  [key: string]: unknown;
}

export interface Contract {
  chainId: number;
  address: Address;
  name?: string;
  /** Publisher-declared interface families; not on-chain compliance proofs. */
  standards?: string[];
  abi: Link;
  clearSigning?: Link;
  [key: string]: unknown;
}

export interface Links {
  website?: string;
  docs?: string;
  support?: string;
  privacy?: string;
  terms?: string;
  [key: string]: unknown;
}

export interface ManifestRoot {
  version: 1;
  origin?: string;
  name: string;
  description?: string;
  methods?: MethodName[];
  icon?: Link;
  maintainers?: Maintainer[];
  contracts?: Contract[];
  links?: Links;
  llm?: Link;
  blocks?: Record<Cid, BlockInfo>;
  previous?: Link;
  updatedAt: number;
  [key: string]: unknown;
}

export interface ManifestEnvelope {
  version: 1;
  root: Link;
  signatures?: Signature[];
  [key: string]: unknown;
}

/** Closed JSON wrapper: exactly `{ envelope, root }`. */
export interface ManifestJson {
  envelope: ManifestEnvelope;
  root: ManifestRoot;
}

export const MANIFEST_VERSION = 1;

export const MANIFEST_LIMITS = {
  envelopeBytes: 64 * 1024,
  rootBytes: 256 * 1024,
  abiBytes: 1024 * 1024,
  otherBlockBytes: 1024 * 1024,
  descriptorBytes: 256 * 1024,
  iconBytes: 256 * 1024,
  llmBytes: 1024 * 1024,
  totalFetchedBytes: 8 * 1024 * 1024,
  rootLinks: 128,
  contracts: 64,
  standardsPerContract: 16,
  methods: 64,
  maintainers: 16,
  signatures: 16,
  signatureBytes: 4 * 1024,
  nameBytes: 128,
  methodBytes: 128,
  cidBytes: 128,
  urlBytes: 2 * 1024,
  descriptionBytes: 4 * 1024,
  blockDescriptionBytes: 512,
} as const;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CONTRACT_STANDARD = /^(?:erc|eip)[1-9][0-9]{0,5}$/;
const SIGNATURE_HEX = /^0x(?:[0-9a-fA-F]{2})+$/;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const NIP05 = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ICON_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);
const JSON_TYPES = new Set(['application/json']);
const LLM_TYPES = new Set(['text/plain', 'text/markdown']);

const ROOT_KNOWN = new Set([
  'version', 'origin', 'name', 'description', 'methods', 'icon', 'maintainers',
  'contracts', 'links', 'llm', 'blocks', 'previous', 'updatedAt',
]);

function fail(label: string): never {
  throw new Error(label);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(label);
  return value;
}

function extensions(source: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    if (known.has(key)) continue;
    Object.defineProperty(out, key, {
      value: source[key],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function text(value: unknown, label: string, maxBytes = MANIFEST_LIMITS.urlBytes, allowEmpty = false): string {
  if (typeof value !== 'string') fail(label);
  const bytes = utf8Length(value);
  if ((!allowEmpty && bytes === 0) || bytes > maxBytes) fail(label);
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail(label);
  return value as number;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(label);
  return value as number;
}

function parseLinkValue(value: unknown, label: string): Link {
  if (!isLink(value)) fail(label);
  const cid = canonicalCid(value['/']);
  if (utf8Length(cid) > MANIFEST_LIMITS.cidBytes) fail(label);
  return { '/': cid };
}

function parseUrl(value: unknown, label: string, origin = false): string {
  const raw = text(value, label, MANIFEST_LIMITS.urlBytes);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(label);
  }
  if (url.username || url.password) fail(label);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    fail(label);
  }
  if (origin) {
    if (url.pathname !== '/' || url.search || url.hash || raw !== url.origin) fail(label);
  }
  return raw;
}

function parseSignature(value: unknown): Signature {
  const source = record(value, 'Manifest signature is invalid');
  const type = source.type;
  if (type === 'nostr') {
    const allowed = new Set(['type', 'signer', 'signature']);
    if (Object.keys(source).some((key) => !allowed.has(key))) fail('Manifest signature is invalid');
    const signer = source.signer;
    const signature = source.signature;
    if (typeof signer !== 'string' || !HEX64.test(signer)) fail('Manifest signature is invalid');
    if (typeof signature !== 'string' || !HEX128.test(signature)) fail('Manifest signature is invalid');
    return { type: 'nostr', signer, signature };
  }
  if (type === 'ethereum') {
    const allowed = new Set(['type', 'signer', 'signature', 'chainId']);
    if (Object.keys(source).some((key) => !allowed.has(key))) fail('Manifest signature is invalid');
    const signer = source.signer;
    const signature = source.signature;
    if (typeof signer !== 'string' || !ADDRESS.test(signer)) fail('Manifest signature is invalid');
    if (typeof signature !== 'string' || !SIGNATURE_HEX.test(signature) ||
        signature.length > 2 + MANIFEST_LIMITS.signatureBytes * 2) {
      fail('Manifest signature is invalid');
    }
    const parsed: Signature = { type: 'ethereum', signer: signer as Address, signature: signature as `0x${string}` };
    if (source.chainId !== undefined) parsed.chainId = positiveInteger(source.chainId, 'Manifest signature is invalid');
    return parsed;
  }
  fail('Manifest signature is invalid');
}

function parseMaintainer(value: unknown): Maintainer {
  const source = record(value, 'Manifest maintainer is invalid');
  const out: Maintainer = {};
  if (source.name !== undefined) out.name = text(source.name, 'Manifest maintainer name is invalid', MANIFEST_LIMITS.nameBytes);
  if (source.url !== undefined) out.url = parseUrl(source.url, 'Manifest maintainer URL is invalid');
  if (source.nostr !== undefined) {
    if (typeof source.nostr !== 'string' || !HEX64.test(source.nostr)) fail('Manifest maintainer nostr is invalid');
    out.nostr = source.nostr;
  }
  if (source.nip05 !== undefined) {
    if (typeof source.nip05 !== 'string' || source.nip05.length > 255 || !NIP05.test(source.nip05)) {
      fail('Manifest maintainer NIP-05 is invalid');
    }
    out.nip05 = source.nip05;
  }
  if (out.name === undefined && out.url === undefined && out.nostr === undefined && out.nip05 === undefined) {
    fail('Manifest maintainer is empty');
  }
  return Object.assign(extensions(source, new Set(['name', 'url', 'nostr', 'nip05'])), out) as Maintainer;
}

function parseContract(value: unknown): Contract {
  const source = record(value, 'Manifest contract is invalid');
  const chainId = positiveInteger(source.chainId, 'Manifest contract chainId is invalid');
  if (typeof source.address !== 'string' || !ADDRESS.test(source.address)) {
    fail('Manifest contract address is invalid');
  }
  const abi = parseLinkValue(source.abi, 'Manifest contract ABI is invalid');
  const out: Contract = { chainId, address: source.address as Address, abi };
  if (source.name !== undefined) out.name = text(source.name, 'Manifest contract name is invalid', MANIFEST_LIMITS.nameBytes);
  if (source.standards !== undefined) {
    if (!Array.isArray(source.standards) || source.standards.length > MANIFEST_LIMITS.standardsPerContract ||
        source.standards.some((item) => typeof item !== 'string' || !CONTRACT_STANDARD.test(item))) {
      fail('Manifest contract standards are invalid');
    }
    const standards = source.standards as string[];
    if (standards.some((item, index) => index > 0 && standards[index - 1]! >= item)) {
      fail('Manifest contract standards must be sorted and unique');
    }
    out.standards = [...standards];
  }
  if (source.clearSigning !== undefined) {
    out.clearSigning = parseLinkValue(source.clearSigning, 'Manifest contract clearSigning is invalid');
  }
  return Object.assign(extensions(source, new Set(['chainId', 'address', 'name', 'standards', 'abi', 'clearSigning'])), out) as Contract;
}

function parseLinks(value: unknown): Links {
  const source = record(value, 'Manifest links are invalid');
  const out: Links = {};
  for (const key of ['website', 'docs', 'support', 'privacy', 'terms'] as const) {
    if (source[key] !== undefined) out[key] = parseUrl(source[key], `Manifest ${key} URL is invalid`);
  }
  const known = new Set(['website', 'docs', 'support', 'privacy', 'terms']);
  return Object.assign(extensions(source, known), out) as Links;
}

function parseBlockInfo(value: unknown): BlockInfo {
  const source = record(value, 'Manifest block info is invalid');
  const size = nonNegativeInteger(source.size, 'Manifest block size is invalid');
  if (typeof source.mediaType !== 'string' || !MEDIA_TYPE.test(source.mediaType)) {
    fail('Manifest block media type is invalid');
  }
  const out: BlockInfo = { size, mediaType: source.mediaType };
  if (source.description !== undefined) {
    out.description = text(
      source.description,
      'Manifest block description is invalid',
      MANIFEST_LIMITS.blockDescriptionBytes,
      true,
    );
  }
  const known = new Set(['size', 'mediaType', 'description']);
  return Object.assign(extensions(source, known), out) as BlockInfo;
}

function parseBlocks(value: unknown): Record<Cid, BlockInfo> {
  const source = record(value, 'Manifest blocks are invalid');
  const out: Record<Cid, BlockInfo> = {};
  for (const key of Object.keys(source)) {
    const cid = canonicalCid(key);
    if (utf8Length(cid) > MANIFEST_LIMITS.cidBytes) fail('Manifest block CID is invalid');
    Object.defineProperty(out, cid, {
      value: parseBlockInfo(source[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function parseMethods(value: unknown): MethodName[] {
  if (!Array.isArray(value) || value.length > MANIFEST_LIMITS.methods) fail('Manifest methods are invalid');
  const methods = value.map((item) => text(item, 'Manifest method is invalid', MANIFEST_LIMITS.methodBytes));
  for (let index = 1; index < methods.length; index++) {
    if (methods[index - 1]! >= methods[index]!) fail('Manifest methods must be sorted and unique');
  }
  return methods;
}

function checkContentType(
  blocks: Record<Cid, BlockInfo> | undefined,
  link: Link | undefined,
  allowed: Set<string>,
  label: string,
): void {
  if (!link || !blocks) return;
  const block = blocks[link['/']];
  if (!block) fail(label);
  if (!allowed.has(block.mediaType.toLowerCase())) fail(label);
}

/** Validate and normalize an envelope. Unknown members are preserved. */
export function parseManifestEnvelope(value: unknown): ManifestEnvelope {
  const source = record(value, 'Manifest envelope is invalid');
  if (source.version !== MANIFEST_VERSION) fail('Manifest envelope version is unsupported');
  const root = parseLinkValue(source.root, 'Manifest envelope root is invalid');
  const out: ManifestEnvelope = { version: 1, root };
  if (source.signatures !== undefined) {
    if (!Array.isArray(source.signatures) || source.signatures.length < 1 ||
        source.signatures.length > MANIFEST_LIMITS.signatures) {
      fail('Manifest signatures are invalid');
    }
    out.signatures = source.signatures.map(parseSignature);
  }
  const known = new Set(['version', 'root', 'signatures']);
  const result = Object.assign(extensions(source, known), out) as ManifestEnvelope;
  if (encodeManifestEnvelope(result).length > MANIFEST_LIMITS.envelopeBytes) {
    fail('Manifest envelope is too large');
  }
  return result;
}

/** Validate and normalize a root. Unknown members are preserved for CID use. */
export function parseManifestRoot(value: unknown): ManifestRoot {
  const source = record(value, 'Manifest root is invalid');
  if (source.version !== MANIFEST_VERSION) fail('Manifest root version is unsupported');
  const name = text(source.name, 'Manifest name is invalid', MANIFEST_LIMITS.nameBytes);
  const updatedAt = nonNegativeInteger(source.updatedAt, 'Manifest updatedAt is invalid');
  const out: ManifestRoot = { version: 1, name, updatedAt };

  if (source.origin !== undefined) out.origin = parseUrl(source.origin, 'Manifest origin is invalid', true);
  if (source.description !== undefined) {
    out.description = text(source.description, 'Manifest description is invalid', MANIFEST_LIMITS.descriptionBytes, true);
  }
  if (source.methods !== undefined) out.methods = parseMethods(source.methods);
  if (source.icon !== undefined) out.icon = parseLinkValue(source.icon, 'Manifest icon link is invalid');
  if (source.llm !== undefined) out.llm = parseLinkValue(source.llm, 'Manifest llm link is invalid');
  if (source.previous !== undefined) out.previous = parseLinkValue(source.previous, 'Manifest previous link is invalid');
  if (source.maintainers !== undefined) {
    if (!Array.isArray(source.maintainers)) fail('Manifest maintainers are invalid');
    if (source.maintainers.length > MANIFEST_LIMITS.maintainers) fail('Manifest maintainers are too many');
    out.maintainers = source.maintainers.map(parseMaintainer);
  }
  if (source.contracts !== undefined) {
    if (!Array.isArray(source.contracts)) fail('Manifest contracts are invalid');
    if (source.contracts.length > MANIFEST_LIMITS.contracts) fail('Manifest contracts are too many');
    out.contracts = source.contracts.map(parseContract);
    const keys = new Set(out.contracts.map((item) => `${item.chainId}:${item.address.toLowerCase()}`));
    if (keys.size !== out.contracts.length) fail('Manifest contracts are duplicated');
  }
  if (source.links !== undefined) out.links = parseLinks(source.links);
  if (source.blocks !== undefined) out.blocks = parseBlocks(source.blocks);

  const contentLinks: Array<{ link: Link; allowed: Set<string>; label: string }> = [];
  if (out.icon) contentLinks.push({ link: out.icon, allowed: ICON_TYPES, label: 'Manifest icon block is invalid' });
  if (out.llm) contentLinks.push({ link: out.llm, allowed: LLM_TYPES, label: 'Manifest llm block is invalid' });
  for (const contract of out.contracts ?? []) {
    contentLinks.push({ link: contract.abi, allowed: JSON_TYPES, label: 'Manifest ABI block is invalid' });
    if (contract.clearSigning) {
      contentLinks.push({ link: contract.clearSigning, allowed: JSON_TYPES, label: 'Manifest clearSigning block is invalid' });
    }
  }
  if (contentLinks.length + (out.previous ? 1 : 0) > MANIFEST_LIMITS.rootLinks) {
    fail('Manifest has too many links');
  }
  if (contentLinks.length > 0 && !out.blocks) fail('Manifest blocks are required');
  for (const item of contentLinks) {
    checkContentType(out.blocks, item.link, item.allowed, item.label);
  }

  const known = ROOT_KNOWN;
  const result = Object.assign(extensions(source, known), out) as ManifestRoot;
  if (encodeManifestRoot(result).length > MANIFEST_LIMITS.rootBytes) fail('Manifest root is too large');
  return result;
}

export function encodeManifestEnvelope(envelope: ManifestEnvelope): Uint8Array {
  return encodeDagCbor(envelope);
}

export function encodeManifestRoot(root: ManifestRoot): Uint8Array {
  return encodeDagCbor(root);
}

/** Canonical CIDv1 (dag-cbor, sha2-256, lowercase base32) of the root bytes. */
export function manifestRootCid(root: ManifestRoot): string {
  return cidBase32(createCid(encodeManifestRoot(root), DAG_CBOR_CODEC));
}

export function manifestEnvelopeCid(envelope: ManifestEnvelope): string {
  return cidBase32(createCid(encodeManifestEnvelope(envelope), DAG_CBOR_CODEC));
}

export function manifestRootLink(root: ManifestRoot): Link {
  return { '/': manifestRootCid(root) };
}

/** Enforce root CID == envelope.root. */
export function validateManifestPair(envelopeValue: unknown, rootValue: unknown): ManifestJson {
  const envelope = parseManifestEnvelope(envelopeValue);
  const root = parseManifestRoot(rootValue);
  if (envelope.root['/'] !== manifestRootCid(root)) {
    fail('Manifest root CID does not match envelope root');
  }
  return { envelope, root };
}

/**
 * Validate a JSON wrapper or an already parsed `{ envelope, root }`. The wrapper
 * is closed and the root bytes must match the envelope root link.
 */
export function parseManifestJson(value: unknown): ManifestJson {
  const parsed = typeof value === 'string' ? parseCanonicalJson(value) : value;
  const source = record(parsed, 'Manifest JSON is invalid');
  const keys = Object.keys(source);
  if (keys.length !== 2 || !keys.includes('envelope') || !keys.includes('root')) {
    fail('Manifest JSON is invalid');
  }
  return validateManifestPair(source.envelope, source.root);
}
