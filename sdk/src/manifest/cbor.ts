/** Canonical DAG-CBOR encoding for manifest envelopes and roots. */

import { encode as dagCborEncode } from '@ipld/dag-cbor';
import { base32 } from 'multiformats/bases/base32';
import { CID } from 'multiformats/cid';
import { DAG_CBOR_CODEC, cidBase32, createCid } from '../ipld/cid.ts';
import { canonicalCid, isLink, type Link } from './value.ts';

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

const MAX_DEPTH = 128;

function invalid(message: string): never {
  throw new Error(message);
}

function linkCid(value: Link): CID {
  return CID.parse(canonicalCid(value['/']), base32);
}

function convert(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) invalid('DAG-CBOR nesting is too deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) invalid('DAG-CBOR floats are not supported');
    return BigInt(value);
  }
  if (typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map((item) => convert(item, depth + 1));
  if (typeof value !== 'object') invalid('DAG-CBOR value is not supported');
  if (isLink(value)) return linkCid(value);
  if (Object.prototype.hasOwnProperty.call(value, '/')) {
    invalid('DAG-CBOR link is not canonical');
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value) {
      if (typeof key !== 'string') invalid('DAG-CBOR map keys must be strings');
      if (item === undefined) invalid('DAG-CBOR values must not be undefined');
      Object.defineProperty(out, key, {
        value: convert(item, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    invalid('DAG-CBOR value is not supported');
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const item = source[key];
    if (item === undefined) invalid('DAG-CBOR values must not be undefined');
    Object.defineProperty(out, key, {
      value: convert(item, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Deterministic DAG-CBOR encoding: map keys are sorted by encoded byte length and
 * then bytewise, links use tag 42, and floats/undefined/non-DAG values reject.
 */
export function encodeDagCbor(value: unknown): Uint8Array {
  return dagCborEncode(convert(value, 0));
}
/** Canonical CIDv1 text of a deterministic DAG-CBOR value. */
export function dagCborCid(value: unknown): string {
  return cidBase32(createCid(encodeDagCbor(value), DAG_CBOR_CODEC));
}
