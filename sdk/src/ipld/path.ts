import { MAX_BLOCK_BYTES, MAX_PATH_BYTES, MAX_PATH_SEGMENTS } from './blocks.ts';
import { DAG_CBOR_CODEC, parseCid } from './cid.ts';
import { decodeDagCbor, type DagValue } from './dagcbor.ts';

export const MAX_PATH_HOPS = 64;
const encoder = new TextEncoder();

export interface PathExchange {
  store: { get(cid: string): { bytes: Uint8Array; codec: number } | undefined };
  requestBlock(cid: string): Promise<Uint8Array>;
}

export interface ResolvedBlock {
  cid: string;
  codec: number;
  bytes: Uint8Array;
}

export interface PathOptions {
  maxSegments?: number;
  maxHops?: number;
}

const TOO_LARGE = 'Payload reference path is too large';
const INVALID = 'Payload reference is invalid';

function invalid(): never {
  throw new Error(INVALID);
}

function tooLarge(): never {
  throw new Error(TOO_LARGE);
}

function isLink(value: DagValue): value is { link: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    !(value instanceof Uint8Array) && !(value instanceof Map) &&
    typeof (value as { link?: unknown }).link === 'string';
}

function arrayIndex(segment: string): number | undefined {
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) return undefined;
  const index = Number(segment);
  return Number.isSafeInteger(index) ? index : undefined;
}

/**
 * Walk `path` from `rootCid` across dag-cbor maps/arrays and tag-42 links.
 * Only locally stored or peer-exchanged blocks are used; missing blocks
 * surface as `ipld_block_missing`. Returns the terminal block's exact bytes.
 */
export async function resolvePath(
  exchange: PathExchange,
  rootCid: string,
  path: readonly string[],
  options: PathOptions = {},
): Promise<ResolvedBlock> {
  const maxSegments = options.maxSegments ?? MAX_PATH_SEGMENTS;
  const maxHops = options.maxHops ?? MAX_PATH_HOPS;
  if (!Number.isSafeInteger(maxSegments) || maxSegments < 0 ||
      !Number.isSafeInteger(maxHops) || maxHops < 0) {
    invalid();
  }
  if (path.length > maxSegments) tooLarge();
  let pathBytes = 0;
  for (const segment of path) {
    if (typeof segment !== 'string') invalid();
    pathBytes += encoder.encode(segment).byteLength;
    if (pathBytes > MAX_PATH_BYTES) tooLarge();
  }

  const load = async (cid: string): Promise<{ cid: string; codec: number; bytes: Uint8Array }> => {
    let codec: number;
    try {
      codec = parseCid(cid).codec;
    } catch {
      return invalid();
    }
    const local = exchange.store.get(cid);
    const bytes = local ? local.bytes : await exchange.requestBlock(cid);
    if (!(bytes instanceof Uint8Array)) invalid();
    if (local && local.codec !== codec) invalid();
    if (bytes.length > MAX_BLOCK_BYTES) tooLarge();
    return { cid, codec, bytes };
  };

  const decode = (block: { codec: number; bytes: Uint8Array }): DagValue => {
    if (block.codec !== DAG_CBOR_CODEC) invalid();
    try {
      return decodeDagCbor(block.bytes);
    } catch {
      return invalid();
    }
  };

  let block = await load(rootCid);
  if (path.length === 0) return block;

  let value = decode(block);
  let hops = 0;
  for (const segment of path) {
    if (isLink(value)) {
      if (++hops > maxHops) tooLarge();
      block = await load(value.link);
      value = decode(block);
    }
    if (Array.isArray(value)) {
      const index = arrayIndex(segment);
      if (index === undefined || index >= value.length) invalid();
      value = value[index]!;
    } else if (value instanceof Map) {
      if (!value.has(segment)) invalid();
      value = value.get(segment)!;
    } else {
      invalid();
    }
  }

  // A path that ends on a link resolves to the linked block.
  if (isLink(value)) {
    if (++hops > maxHops) tooLarge();
    block = await load(value.link);
  }
  return block;
}
