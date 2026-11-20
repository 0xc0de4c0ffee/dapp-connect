import { concatBytes } from '@noble/hashes/utils.js';
import {
  DAG_CBOR_CODEC,
  cidBase32,
  cidFromDigest,
  createCid,
  parseCid,
} from '../ipld/cid.ts';
import { decodeDagCbor, type DagValue } from '../ipld/dagcbor.ts';

/** DAG-CBOR value accepted by the encoder. Objects are encoded as maps. */
export type DagCborValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | readonly DagCborValue[]
  | ReadonlyMap<string, DagCborValue>
  | { readonly [key: string]: DagCborValue };

export interface Link {
  '/': string;
}

const MAX_DEPTH = 128;
const LINK_TAG = 42;
const UTF8 = new TextEncoder();

function invalid(message: string): never {
  throw new Error(message);
}

export function utf8Bytes(value: string): Uint8Array {
  return UTF8.encode(value);
}

export function utf8Length(value: string): number {
  return utf8Bytes(value).length;
}

/**
 * Validate a canonical CIDv1 text form and return it unchanged. Manifest links
 * MUST use lowercase base32, so base36 and non-canonical forms are rejected.
 */
export function canonicalCid(text: string): string {
  if (typeof text !== 'string' || text.length < 2 || text.length > 128) {
    invalid('Manifest CID is invalid');
  }
  let parsed: { codec: number; digest: Uint8Array };
  try {
    parsed = parseCid(text);
  } catch {
    invalid('Manifest CID is invalid');
  }
  const cid = cidFromDigest(parsed.digest, parsed.codec);
  if (cidBase32(cid) !== text) invalid('Manifest CID is not canonical base32');
  return text;
}

/** True when an object is exactly the DAG-JSON link projection `{ "/": cid }`. */
export function isLink(value: unknown): value is Link {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Uint8Array) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '/' &&
    typeof (value as Record<string, unknown>)['/'] === 'string';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    invalid('DAG-JSON bytes are invalid');
  }
  let binary: string;
  try { binary = atob(value); } catch { invalid('DAG-JSON bytes are invalid'); }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytesToBase64(bytes) !== value) invalid('DAG-JSON bytes are not canonical');
  return bytes;
}

function linkBytes(value: Link): Uint8Array {
  const text = canonicalCid(value['/']);
  const { codec, digest } = parseCid(text);
  const cid = cidFromDigest(digest, codec);
  return concatBytes(Uint8Array.from([0]), cid.bytes);
}

function head(major: number, value: number | bigint): Uint8Array {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) invalid('DAG-CBOR length is invalid');
    value = BigInt(value);
  }
  if (value < 0n) invalid('DAG-CBOR length is invalid');
  const prefix = major << 5;
  if (value < 24n) return Uint8Array.from([prefix | Number(value)]);
  if (value <= 0xffn) return Uint8Array.from([prefix | 24, Number(value)]);
  if (value <= 0xffffn) return Uint8Array.from([prefix | 25, Number(value >> 8n), Number(value & 0xffn)]);
  if (value <= 0xffff_ffffn) {
    return Uint8Array.from([
      prefix | 26,
      Number((value >> 24n) & 0xffn),
      Number((value >> 16n) & 0xffn),
      Number((value >> 8n) & 0xffn),
      Number(value & 0xffn),
    ]);
  }
  if (value <= 0xffff_ffff_ffff_ffffn) {
    const out = new Uint8Array(9);
    out[0] = prefix | 27;
    for (let index = 0; index < 8; index++) {
      out[index + 1] = Number((value >> BigInt((7 - index) * 8)) & 0xffn);
    }
    return out;
  }
  invalid('DAG-CBOR integer is too large');
}

function compareKeys(left: Uint8Array, right: Uint8Array): number {
  if (left.length !== right.length) return left.length - right.length;
  for (let index = 0; index < left.length; index++) {
    const delta = left[index]! - right[index]!;
    if (delta !== 0) return delta;
  }
  return 0;
}

function encode(value: unknown, depth: number): Uint8Array {
  if (depth > MAX_DEPTH) invalid('DAG-CBOR nesting is too deep');
  if (value === null) return Uint8Array.from([0xf6]);
  if (value === true) return Uint8Array.from([0xf5]);
  if (value === false) return Uint8Array.from([0xf4]);
  if (typeof value === 'string') {
    const bytes = UTF8.encode(value);
    return concatBytes(head(3, bytes.length), bytes);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) invalid('DAG-CBOR floats are not supported');
    return encodeInteger(BigInt(value));
  }
  if (typeof value === 'bigint') return encodeInteger(value);
  if (value instanceof Uint8Array) return concatBytes(head(2, value.length), value);
  if (Array.isArray(value)) {
    const parts: Uint8Array[] = [head(4, value.length)];
    for (const item of value) parts.push(encode(item, depth + 1));
    return concatBytes(...parts);
  }
  if (typeof value !== 'object') invalid('DAG-CBOR value is not supported');

  if (isLink(value)) {
    const bytes = linkBytes(value);
    return concatBytes(head(6, LINK_TAG), head(2, bytes.length), bytes);
  }
  if (Object.prototype.hasOwnProperty.call(value, '/')) {
    invalid('DAG-CBOR link is not canonical');
  }

  let entries: Array<[Uint8Array, unknown]>;
  if (value instanceof Map) {
    entries = [];
    for (const [key, item] of value) {
      if (typeof key !== 'string') invalid('DAG-CBOR map keys must be strings');
      entries.push([UTF8.encode(key), item]);
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) invalid('DAG-CBOR value is not supported');
    const source = value as Record<string, unknown>;
    entries = [];
    for (const key of Object.keys(source)) {
      const item = source[key];
      if (item === undefined) invalid('DAG-CBOR values must not be undefined');
      entries.push([UTF8.encode(key), item]);
    }
  }
  entries.sort((left, right) => compareKeys(left[0], right[0]));
  const parts: Uint8Array[] = [head(5, entries.length)];
  for (const [key, item] of entries) {
    parts.push(head(3, key.length), key, encode(item, depth + 1));
  }
  return concatBytes(...parts);
}

function encodeInteger(value: bigint): Uint8Array {
  if (value >= 0n) return head(0, value);
  return head(1, -1n - value);
}

/**
 * Deterministic DAG-CBOR encoding: map keys are sorted by encoded byte length and
 * then bytewise, links use tag 42, and floats/undefined/non-DAG values reject.
 */
export function encodeDagCbor(value: unknown): Uint8Array {
  return encode(value, 0);
}

/** Decode one canonical DAG-CBOR value to its DAG-JSON projection. */
export function decodeManifestValue(bytes: Uint8Array): unknown {
  return toJsonProjection(decodeDagCbor(bytes));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array);
}

/**
 * Convert a DAG-CBOR decoded value (maps and `{ link }`) to the JSON projection
 * used by manifests. Byte strings use the DAG-JSON `{ "/": { "bytes": ... } }`
 * form so the conversion stays lossless.
 */
export function toJsonProjection(value: DagValue | unknown): unknown {
  if (value === null || value === true || value === false || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) invalid('DAG-JSON floats are not supported');
    return value;
  }
  if (typeof value === 'bigint') invalid('DAG-JSON integers must be safe JSON integers');
  if (value instanceof Uint8Array) {
    return { '/': { bytes: bytesToBase64(value) } };
  }
  if (Array.isArray(value)) return value.map((item) => toJsonProjection(item));
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value) {
      if (typeof key !== 'string') invalid('DAG-JSON map keys must be strings');
      Object.defineProperty(out, key, {
        value: toJsonProjection(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  if (isRecord(value)) {
    if (isLink(value)) return { '/': canonicalCid(value['/']) };
    if (Object.prototype.hasOwnProperty.call(value, 'link') && typeof value['link'] === 'string') {
      if (Object.keys(value).length !== 1) invalid('DAG-CBOR link is not canonical');
      const parsed = parseCid(value['link']);
      return { '/': cidBase32(cidFromDigest(parsed.digest, parsed.codec)) };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const item = value[key];
      if (item === undefined) invalid('DAG-JSON values must not be undefined');
      Object.defineProperty(out, key, {
        value: toJsonProjection(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  invalid('DAG-JSON value is not supported');
}

/**
 * Validate and convert an already parsed JSON projection to the DAG-CBOR data
 * model. Links become `{ "/": cid }`, objects stay objects, and unsupported
 * values are rejected.
 */
export function fromJsonProjection(value: unknown): unknown {
  if (value === null || value === true || value === false || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) invalid('Manifest JSON floats are not supported');
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => fromJsonProjection(item));
  if (!isRecord(value)) invalid('Manifest JSON value is not DAG-CBOR representable');
  if (Object.prototype.hasOwnProperty.call(value, '/')) {
    if (isLink(value)) return { '/': canonicalCid(value['/']) };
    const bytes = value['/'];
    if (isRecord(bytes) && Object.keys(bytes).length === 1 &&
        Object.prototype.hasOwnProperty.call(bytes, 'bytes')) {
      return base64ToBytes(bytes.bytes);
    }
    invalid('Manifest JSON link is not canonical');
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (item === undefined) invalid('Manifest JSON values must not be undefined');
    Object.defineProperty(out, key, {
      value: fromJsonProjection(item),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** Lone surrogates cannot re-encode as UTF-8 and are rejected in strings. */
function wellFormed(value: string): boolean {
  const check = (String.prototype as { isWellFormed?: () => boolean }).isWellFormed;
  if (check) return check.call(value);
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

class JsonReader {
  #index = 0;

  constructor(readonly text: string) {}

  parse(): unknown {
    this.#space();
    const value = this.#value(0);
    this.#space();
    if (this.#index !== this.text.length) invalid('Manifest JSON has trailing data');
    return value;
  }

  #space(): void {
    while (this.#index < this.text.length) {
      const char = this.text[this.#index]!;
      if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r') break;
      this.#index++;
    }
  }

  #value(depth: number): unknown {
    if (depth > MAX_DEPTH) invalid('Manifest JSON nesting is too deep');
    const char = this.text[this.#index];
    if (char === '{') return this.#object(depth);
    if (char === '[') return this.#array(depth);
    if (char === '"') return this.#string();
    if (char === 't') return this.#literal('true', true);
    if (char === 'f') return this.#literal('false', false);
    if (char === 'n') return this.#literal('null', null);
    if (char === '-' || (char !== undefined && char >= '0' && char <= '9')) return this.#number();
    invalid('Manifest JSON value is invalid');
  }

  #literal(text: string, value: unknown): unknown {
    if (this.text.slice(this.#index, this.#index + text.length) !== text) {
      invalid('Manifest JSON value is invalid');
    }
    this.#index += text.length;
    return value;
  }

  #number(): number {
    const start = this.#index;
    while (this.#index < this.text.length) {
      const char = this.text[this.#index]!;
      if (char === '-' || char === '+' || char === '.' || char === 'e' || char === 'E' ||
          (char >= '0' && char <= '9')) {
        this.#index++;
        continue;
      }
      break;
    }
    const raw = this.text.slice(start, this.#index);
    if (!/^-?(?:0|[1-9][0-9]*)$/.test(raw)) {
      invalid('Manifest JSON floats are not supported');
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) invalid('Manifest JSON integer is not safe');
    return value === 0 ? 0 : value;
  }

  #string(): string {
    const start = this.#index;
    this.#index++;
    while (this.#index < this.text.length) {
      const char = this.text[this.#index]!;
      if (char === '\\') {
        this.#index += 2;
        continue;
      }
      if (char === '"') {
        this.#index++;
        let parsed: string;
        try {
          parsed = JSON.parse(this.text.slice(start, this.#index)) as string;
        } catch {
          invalid('Manifest JSON string is invalid');
        }
        if (!wellFormed(parsed)) invalid('Manifest JSON string is invalid');
        return parsed;
      }
      if (char.charCodeAt(0) < 0x20) invalid('Manifest JSON string is invalid');
      this.#index++;
    }
    invalid('Manifest JSON string is truncated');
  }

  #array(depth: number): unknown[] {
    this.#index++;
    this.#space();
    const out: unknown[] = [];
    if (this.text[this.#index] === ']') {
      this.#index++;
      return out;
    }
    for (;;) {
      out.push(this.#value(depth + 1));
      this.#space();
      const char = this.text[this.#index];
      if (char === ',') {
        this.#index++;
        this.#space();
        continue;
      }
      if (char === ']') {
        this.#index++;
        return out;
      }
      invalid('Manifest JSON array is invalid');
    }
  }

  #object(depth: number): Record<string, unknown> {
    this.#index++;
    this.#space();
    const out: Record<string, unknown> = {};
    const keys = new Set<string>();
    if (this.text[this.#index] === '}') {
      this.#index++;
      return out;
    }
    for (;;) {
      if (this.text[this.#index] !== '"') invalid('Manifest JSON object key is invalid');
      const key = this.#string();
      if (keys.has(key)) invalid('Manifest JSON object contains duplicate keys');
      keys.add(key);
      this.#space();
      if (this.text[this.#index] !== ':') invalid('Manifest JSON object is invalid');
      this.#index++;
      this.#space();
      const value = this.#value(depth + 1);
      if (value === undefined) invalid('Manifest JSON values must not be undefined');
      Object.defineProperty(out, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      this.#space();
      const char = this.text[this.#index];
      if (char === ',') {
        this.#index++;
        this.#space();
        continue;
      }
      if (char === '}') {
        this.#index++;
        return out;
      }
      invalid('Manifest JSON object is invalid');
    }
  }
}

/**
 * Parse JSON while rejecting duplicate object names, floating-point values,
 * unsafe integers, trailing data, and non-DAG-CBOR values.
 */
export function parseCanonicalJson(text: string): unknown {
  if (typeof text !== 'string') invalid('Manifest JSON is invalid');
  return fromJsonProjection(new JsonReader(text).parse());
}

/** Canonical CIDv1 text of a deterministic DAG-CBOR value. */
export function dagCborCid(value: unknown): string {
  return cidBase32(createCid(encodeDagCbor(value), DAG_CBOR_CODEC));
}
