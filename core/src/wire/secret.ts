import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey } from 'nostr-tools';
import { isHex32 } from 'nostr-tools/utils';

/**
 * one-time secret: exactly 32 bytes encoded as 64 lowercase hex
 * characters without a `0x` prefix. It is a URI credential, not a transport key.
 */
export function isSecret(value: unknown): value is string {
  return typeof value === 'string' && isHex32(value);
}

export function createSecret(): string {
  return bytesToHex(generateSecretKey());
}
