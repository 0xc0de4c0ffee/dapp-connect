import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { generateSecretKey } from 'nostr-tools';
import { isHex32 } from 'nostr-tools/utils';

/**
 * ERC-X one-time secret: exactly 32 bytes encoded as 64 lowercase hex
 * characters without a `0x` prefix. It is a URI credential, not a transport key.
 */
export function isErcXSecret(value: unknown): value is string {
  return typeof value === 'string' && isHex32(value);
}

export function ercXSecretBytes(value: string): Uint8Array {
  if (!isErcXSecret(value)) throw new Error('ERC-X secret is invalid');
  return hexToBytes(value);
}

export function createErcXSecret(): string {
  return bytesToHex(generateSecretKey());
}
