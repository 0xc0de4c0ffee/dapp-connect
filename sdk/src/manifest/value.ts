/** Canonical manifest CID/link helpers and UTF-8 byte lengths. */

import { utf8Size } from 'dapp-connect/shared';
import { cidBase32, cidFromDigest, parseCid } from '../ipld/cid.ts';

const UTF8 = new TextEncoder();

export interface Link {
  '/': string;
}
function invalid(message: string): never {
  throw new Error(message);
}

export function utf8Bytes(value: string): Uint8Array {
  return UTF8.encode(value);
}

export function utf8Length(value: string): number {
  return utf8Size(value);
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

/** True when an object is exactly the schema link projection `{ "/": cid }`. */
export function isLink(value: unknown): value is Link {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Uint8Array) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '/' &&
    typeof (value as Record<string, unknown>)['/'] === 'string';
}
