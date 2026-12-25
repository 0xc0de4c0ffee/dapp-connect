import { utf8ToBytes } from '@noble/hashes/utils.js';
import { encode as dagCborEncode } from '@ipld/dag-cbor';
import * as cborg from 'cborg';
import { CID } from 'multiformats/cid';
import { cidFromBytes } from './cid.ts';

/**
 * Decoded dag-cbor value. Maps use `Map<string, DagValue>` so key order and
 * non-string keys stay unambiguous; tag-42 links become `{ link }`.
 */
export type DagValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | DagValue[]
  | Map<string, DagValue>
  | { link: string };

export const MAX_DECODE_BYTES = 8 * 1_048_576;
const MAX_DEPTH = 256;
const INVALID = 'Payload reference is invalid';

function invalid(): never {
  throw new Error(INVALID);
}

const DECODE_OPTIONS: cborg.DecodeOptions = {
  allowIndefinite: false,
  allowNaN: false,
  allowInfinity: false,
  allowBigInt: true,
  strict: true,
  useMaps: true,
  rejectDuplicateMapKeys: true,
  rejectInvalidUtf8: true,
  coerceUndefinedToNull: false,
  tags: {
    42: (decode) => {
      const bytes = decode();
      if (!(bytes instanceof Uint8Array) || bytes.length < 2 || bytes[0] !== 0) invalid();
      try {
        const binary = bytes.subarray(1);
        cidFromBytes(binary);
        return CID.decode(binary);
      } catch {
        return invalid();
      }
    },
  },
};

function keyAfter(current: Uint8Array, previous: Uint8Array): boolean {
  if (current.length !== previous.length) return current.length > previous.length;
  for (let index = 0; index < current.length; index++) {
    if (current[index] !== previous[index]) return current[index]! > previous[index]!;
  }
  return false;
}

function convert(value: unknown, depth: number): DagValue {
  if (depth > MAX_DEPTH) invalid();
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) invalid();
    return value;
  }
  if (typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map((item) => convert(item, depth + 1));
  if (value instanceof Map) {
    const out = new Map<string, DagValue>();
    let previousKey: Uint8Array | undefined;
    for (const [key, item] of value) {
      if (typeof key !== 'string') invalid();
      const keyBytes = utf8ToBytes(key);
      if (previousKey !== undefined && !keyAfter(keyBytes, previousKey)) invalid();
      previousKey = keyBytes;
      out.set(key, convert(item, depth + 1));
    }
    return out;
  }
  if (value instanceof CID) {
    return { link: cidFromBytes(value.bytes).text };
  }
  return invalid();
}

/** Decode one canonical dag-cbor value, rejecting trailing bytes. */
export function decodeDagCbor(bytes: Uint8Array): DagValue {
  if (!(bytes instanceof Uint8Array)) invalid();
  if (bytes.length > MAX_DECODE_BYTES) throw new Error('Payload is too large');
  let decoded: unknown;
  try {
    decoded = cborg.decode(bytes, DECODE_OPTIONS);
  } catch {
    return invalid();
  }
  try {
    const canonical = dagCborEncode(decoded);
    if (canonical.length !== bytes.length ||
        canonical.some((byte, index) => byte !== bytes[index])) return invalid();
  } catch {
    return invalid();
  }
  try {
    return convert(decoded, 0);
  } catch {
    return invalid();
  }
}
