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
const LINK_TAG = 42n;
const INVALID = 'Payload reference is invalid';

function invalid(): never {
  throw new Error(INVALID);
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

class Reader {
  offset = 0;

  constructor(readonly bytes: Uint8Array) {}

  byte(): number {
    if (this.offset >= this.bytes.length) invalid();
    return this.bytes[this.offset++]!;
  }

  take(length: number): Uint8Array {
    if (length < 0 || length > this.bytes.length - this.offset) invalid();
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  uint(size: number): bigint {
    if (size > this.bytes.length - this.offset) invalid();
    let value = 0n;
    for (let index = 0; index < size; index++) {
      value = (value << 8n) | BigInt(this.bytes[this.offset++]!);
    }
    return value;
  }

  argument(additional: number): bigint {
    if (additional < 24) return BigInt(additional);
    if (additional === 24) {
      const value = BigInt(this.byte());
      if (value < 24n) invalid();
      return value;
    }
    if (additional === 25) {
      const value = this.uint(2);
      if (value <= 0xffn) invalid();
      return value;
    }
    if (additional === 26) {
      const value = this.uint(4);
      if (value <= 0xffffn) invalid();
      return value;
    }
    if (additional === 27) {
      const value = this.uint(8);
      if (value <= 0xffff_ffffn) invalid();
      return value;
    }
    // 28–30 are reserved and 31 is an indefinite length.
    return invalid();
  }

  length(additional: number): number {
    const value = this.argument(additional);
    const remaining = BigInt(this.bytes.length - this.offset);
    // Every container element or string/byte payload needs at least one byte.
    if (value > remaining) invalid();
    return Number(value);
  }

  integer(additional: number, negative: boolean): number | bigint {
    const value = this.argument(additional);
    if (negative) {
      const result = -1n - value;
      return result >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(result) : result;
    }
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
  }

  value(depth: number): DagValue {
    if (depth > MAX_DEPTH) invalid();
    const initial = this.byte();
    const major = initial >>> 5;
    const additional = initial & 0x1f;
    switch (major) {
      case 0:
        return this.integer(additional, false);
      case 1:
        return this.integer(additional, true);
      case 2:
        return this.take(this.length(additional));
      case 3: {
        const bytes = this.take(this.length(additional));
        try {
          return UTF8.decode(bytes);
        } catch {
          return invalid();
        }
      }
      case 4: {
        const length = this.length(additional);
        const out: DagValue[] = [];
        for (let index = 0; index < length; index++) out.push(this.value(depth + 1));
        return out;
      }
      case 5: {
        const length = this.length(additional);
        const out = new Map<string, DagValue>();
        let previousKey: Uint8Array | undefined;
        for (let index = 0; index < length; index++) {
          const keyStart = this.offset;
          const key = this.value(depth + 1);
          const keyBytes = this.bytes.subarray(keyStart, this.offset);
          if (typeof key !== 'string' || out.has(key)) invalid();
          if (previousKey) {
            if (keyBytes.length < previousKey.length) invalid();
            if (keyBytes.length === previousKey.length) {
              let order = 0;
              for (let byte = 0; byte < keyBytes.length; byte++) {
                if (keyBytes[byte] === previousKey[byte]) continue;
                order = keyBytes[byte]! > previousKey[byte]! ? 1 : -1;
                break;
              }
              if (order <= 0) invalid();
            }
          }
          previousKey = keyBytes;
          out.set(key, this.value(depth + 1));
        }
        return out;
      }
      case 6: {
        if (this.argument(additional) !== LINK_TAG) invalid();
        const content = this.value(depth + 1);
        if (!(content instanceof Uint8Array) || content.length < 2 || content[0] !== 0) invalid();
        try {
          return { link: cidFromBytes(content.subarray(1)).text };
        } catch {
          return invalid();
        }
      }
      case 7:
        if (additional === 20) return false;
        if (additional === 21) return true;
        if (additional === 22) return null;
        return invalid();
      default:
        return invalid();
    }
  }
}

/** Decode one canonical dag-cbor value, rejecting trailing bytes. */
export function decodeDagCbor(bytes: Uint8Array): DagValue {
  if (!(bytes instanceof Uint8Array)) invalid();
  if (bytes.length > MAX_DECODE_BYTES) throw new Error('Payload is too large');
  const reader = new Reader(bytes);
  const value = reader.value(0);
  if (reader.offset !== bytes.length) invalid();
  return value;
}
