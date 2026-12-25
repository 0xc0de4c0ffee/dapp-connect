/** Decode canonical DAG-CBOR manifest blocks into schema objects. */

import { cidBase32, cidFromDigest, parseCid } from '../ipld/cid.ts';
import { decodeDagCbor } from '../ipld/dagcbor.ts';

function invalid(message: string): never {
  throw new Error(message);
}

function value(input: unknown, depth: number): unknown {
  if (depth > 128) invalid('Manifest value nesting is too deep');
  if (input === null || typeof input === 'boolean' || typeof input === 'string') return input;
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input)) invalid('Manifest numbers must be safe integers');
    return input;
  }
  if (typeof input === 'bigint') invalid('Manifest integers must be safe integers');
  if (input instanceof Uint8Array) invalid('Manifest values must not contain bytes');
  if (Array.isArray(input)) return input.map((item) => value(item, depth + 1));
  if (input instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of input) {
      if (typeof key !== 'string') invalid('Manifest map keys must be strings');
      Object.defineProperty(out, key, {
        value: value(item, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    if (Object.keys(record).length === 1 && typeof record.link === 'string') {
      const parsed = parseCid(record.link);
      return { '/': cidBase32(cidFromDigest(parsed.digest, parsed.codec)) };
    }
  }
  return invalid('Manifest value is not supported');
}

/** Decode one canonical DAG-CBOR manifest block into its schema object form. */
export function decodeManifestValue(bytes: Uint8Array): unknown {
  return value(decodeDagCbor(bytes), 0);
}
