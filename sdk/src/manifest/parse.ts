/** Strict validation and deterministic encoding for manifest envelopes and roots. */

import {
  DAG_CBOR_CODEC,
  RAW_CODEC,
  cidBase32,
  createCid,
  parseCid,
} from '../ipld/cid.ts';
import { canonicalCid, isLink, utf8Length, type Link } from './value.ts';
import { encodeDagCbor } from './cbor.ts';
import {
  MANIFEST_LIMITS,
  MANIFEST_VERSION,
  type Address,
  type BlockInfo,
  type Cid,
  type Contract,
  type ManifestEnvelope,
  type ManifestRoot,
  type MethodName,
  type Signature,
} from './model.ts';

const HEX128 = /^[0-9a-f]{128}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE_HEX = /^0x(?:[0-9a-fA-F]{2})+$/;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const ICON_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);
const JSON_TYPES = new Set([
  'application/json',
  'application/vnd.ipld.dag-cbor',
]);
const AGENT_TYPES = new Set(['text/markdown']);

const ROOT_KNOWN = new Set([
  'version', 'id', 'name', 'description', 'methods', 'icon', 'maintainers',
  'contracts', 'agents', 'blocks', 'previous', 'updatedAt',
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

function parseSignature(value: unknown): Signature {
  const source = record(value, 'Manifest signature is invalid');
  if (Object.keys(source).some((key) => key !== 'signer' && key !== 'signature')) {
    fail('Manifest signature is invalid');
  }
  const signer = source.signer;
  const signature = source.signature;
  if (typeof signer !== 'string' || typeof signature !== 'string') {
    fail('Manifest signature is invalid');
  }
  const eip155 = /^eip155:(0|[1-9][0-9]*):(0x[0-9a-fA-F]{40})$/.exec(signer);
  const nostr = /^nostr:1237:([0-9a-f]{64})$/.exec(signer);
  if (eip155) {
    const chainId = Number(eip155[1]);
    if (!Number.isSafeInteger(chainId) || chainId < 1 ||
        !SIGNATURE_HEX.test(signature) ||
        signature.length > 2 + MANIFEST_LIMITS.signatureBytes * 2) {
      fail('Manifest signature is invalid');
    }
    return { signer, signature };
  }
  if (nostr) {
    if (!HEX128.test(signature)) fail('Manifest signature is invalid');
    return { signer, signature };
  }
  fail('Manifest signature is invalid');
}

function parseStandards(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > MANIFEST_LIMITS.standardsPerContract ||
      value.some((item) => !Number.isSafeInteger(item) || (item as number) < 1)) {
    fail('Manifest contract standards are invalid');
  }
  const standards = value as number[];
  if (standards.some((item, index) => index > 0 && standards[index - 1]! >= item)) {
    fail('Manifest contract standards must be sorted and unique');
  }
  return [...standards];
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
  if (source.standards !== undefined) out.standards = parseStandards(source.standards);
  if (source.clearSigning !== undefined) {
    out.clearSigning = parseLinkValue(source.clearSigning, 'Manifest contract clearSigning is invalid');
  }
  return Object.assign(extensions(source, new Set([
    'chainId', 'address', 'name', 'standards', 'abi', 'clearSigning',
  ])), out) as Contract;
}

function parseBlockInfo(value: unknown): BlockInfo {
  const source = record(value, 'Manifest block info is invalid');
  const size = nonNegativeInteger(source.size, 'Manifest block size is invalid');
  if (typeof source.mediaType !== 'string' || !MEDIA_TYPE.test(source.mediaType)) {
    fail('Manifest block media type is invalid');
  }
  const out: BlockInfo = { size, mediaType: source.mediaType };
  if (source.name !== undefined) {
    if (typeof source.name !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(source.name) ||
        source.name === '.' || source.name === '..') {
      fail('Manifest block name is invalid');
    }
    out.name = source.name;
  }
  if (source.description !== undefined) {
    out.description = text(
      source.description,
      'Manifest block description is invalid',
      MANIFEST_LIMITS.blockDescriptionBytes,
      true,
    );
  }
  const known = new Set(['size', 'mediaType', 'name', 'description']);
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

/**
 * Draft leaf rule: a structured-codec CID MUST declare the matching media type.
 * `raw` CIDs carry no constraint; `dag-pb`/UnixFS and plain `json` codec leaves
 * are outside this draft.
 */
export function assertManifestLeafCodec(cid: string, mediaType: string): void {
  const codec = parseCid(cid).codec;
  if (codec === RAW_CODEC) return;
  if (codec !== DAG_CBOR_CODEC) throw new Error('Manifest leaf codec is unsupported');
  if (mediaType.toLowerCase() !== 'application/vnd.ipld.dag-cbor') {
    throw new Error('Manifest leaf codec and media type do not match');
  }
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
  assertManifestLeafCodec(link['/'], block.mediaType);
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

function parseMaintainersField(value: unknown): string[] {
  if (!Array.isArray(value)) fail('Manifest maintainers are invalid');
  if (value.length > MANIFEST_LIMITS.maintainers) fail('Manifest maintainers are too many');
  return value.map((item) =>
    text(item, 'Manifest maintainer is invalid', MANIFEST_LIMITS.maintainerBytes));
}

function parseContractsField(value: unknown): Contract[] {
  if (!Array.isArray(value)) fail('Manifest contracts are invalid');
  if (value.length > MANIFEST_LIMITS.contracts) fail('Manifest contracts are too many');
  const contracts = value.map(parseContract);
  const keys = new Set(contracts.map((item) => `${item.chainId}:${item.address.toLowerCase()}`));
  if (keys.size !== contracts.length) fail('Manifest contracts are duplicated');
  return contracts;
}

function collectContentLinks(root: ManifestRoot): Array<{
  link: Link; allowed: Set<string>; label: string;
}> {
  const links: Array<{ link: Link; allowed: Set<string>; label: string }> = [];
  if (root.icon) links.push({ link: root.icon, allowed: ICON_TYPES, label: 'Manifest icon block is invalid' });
  if (root.agents) links.push({ link: root.agents, allowed: AGENT_TYPES, label: 'Manifest agents block is invalid' });
  for (const contract of root.contracts ?? []) {
    links.push({ link: contract.abi, allowed: JSON_TYPES, label: 'Manifest ABI block is invalid' });
    if (contract.clearSigning) {
      links.push({ link: contract.clearSigning, allowed: JSON_TYPES, label: 'Manifest clearSigning block is invalid' });
    }
  }
  return links;
}

function validateRootContent(root: ManifestRoot): void {
  const contentLinks = collectContentLinks(root);
  if (contentLinks.length + (root.previous ? 1 : 0) > MANIFEST_LIMITS.rootLinks) {
    fail('Manifest has too many links');
  }
  if (contentLinks.length > 0 && !root.blocks) fail('Manifest blocks are required');
  for (const item of contentLinks) {
    checkContentType(root.blocks, item.link, item.allowed, item.label);
  }
  const referenced = new Set(contentLinks.map((item) => item.link['/']));
  for (const cid of Object.keys(root.blocks ?? {})) {
    if (!referenced.has(cid)) fail('Manifest contains an unreferenced block');
  }
  const agentsName = root.agents ? root.blocks?.[root.agents['/']]?.name : undefined;
  if (agentsName !== undefined && agentsName !== 'llms.txt' && agentsName !== 'AGENTS.md') {
    fail('Manifest agents block name is invalid');
  }
}

/** Validate and normalize a root. Unknown members are preserved for CID use. */
export function parseManifestRoot(value: unknown): ManifestRoot {
  const source = record(value, 'Manifest root is invalid');
  if (source.version !== MANIFEST_VERSION) fail('Manifest root version is unsupported');
  const out: ManifestRoot = {
    version: 1,
    name: text(source.name, 'Manifest name is invalid', MANIFEST_LIMITS.nameBytes),
    updatedAt: nonNegativeInteger(source.updatedAt, 'Manifest updatedAt is invalid'),
  };
  if (source.id !== undefined) out.id = text(source.id, 'Manifest id is invalid', MANIFEST_LIMITS.idBytes);
  if (source.description !== undefined) {
    out.description = text(
      source.description, 'Manifest description is invalid',
      MANIFEST_LIMITS.descriptionBytes, true,
    );
  }
  if (source.methods !== undefined) out.methods = parseMethods(source.methods);
  if (source.icon !== undefined) out.icon = parseLinkValue(source.icon, 'Manifest icon link is invalid');
  if (source.agents !== undefined) out.agents = parseLinkValue(source.agents, 'Manifest agents link is invalid');
  if (source.previous !== undefined) out.previous = parseLinkValue(source.previous, 'Manifest previous link is invalid');
  if (source.maintainers !== undefined) out.maintainers = parseMaintainersField(source.maintainers);
  if (source.contracts !== undefined) out.contracts = parseContractsField(source.contracts);
  if (source.blocks !== undefined) out.blocks = parseBlocks(source.blocks);
  validateRootContent(out);
  const result = Object.assign(extensions(source, ROOT_KNOWN), out) as ManifestRoot;
  if (encodeManifestRoot(result).length > MANIFEST_LIMITS.rootBytes) fail('Manifest root is too large');
  return result;
}

export function encodeManifestEnvelope(envelope: ManifestEnvelope): Uint8Array {
  return encodeDagCbor(envelope);
}

export function encodeManifestRoot(root: ManifestRoot): Uint8Array {
  return encodeDagCbor(root);
}

/**
 * DAG-CBOR writer helper: canonical CIDv1 of a locally constructed root.
 * Fetched roots are verified against their declared codec's exact bytes, not
 * re-encoded through this helper.
 */
export function manifestRootCid(root: ManifestRoot): string {
  return cidBase32(createCid(encodeManifestRoot(root), DAG_CBOR_CODEC));
}

export function manifestEnvelopeCid(envelope: ManifestEnvelope): string {
  return cidBase32(createCid(encodeManifestEnvelope(envelope), DAG_CBOR_CODEC));
}

export function manifestRootLink(root: ManifestRoot): Link {
  return { '/': manifestRootCid(root) };
}
