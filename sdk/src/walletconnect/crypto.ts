import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { base64 } from '@scure/base';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { utf8Size } from 'dapp-connect/shared';
import { MAX_WC_MESSAGE_BYTES, WC_HEX_32 } from './constants.ts';

export interface WcKeyPair { privateKey: string; publicKey: string }

const decoder = new TextDecoder();

export function keyBytes(hex: string): Uint8Array {
  if (!WC_HEX_32.test(hex)) throw new Error('WalletConnect key must be 32-byte lowercase hex');
  return hexToBytes(hex);
}

function base64Encode(bytes: Uint8Array): string {
  return base64.encode(bytes);
}

function base64Decode(value: string): Uint8Array {
  try {
    return base64.decode(value);
  } catch {
    throw new Error('WalletConnect envelope is invalid');
  }
}

export function generateWcKeyPair(): WcKeyPair {
  const privateKey = randomBytes(32);
  return { privateKey: bytesToHex(privateKey), publicKey: bytesToHex(x25519.getPublicKey(privateKey)) };
}

export function deriveWcSymKey(privateKey: string, publicKey: string): string {
  const shared = x25519.getSharedSecret(keyBytes(privateKey), keyBytes(publicKey));
  return bytesToHex(hkdf(sha256, shared, undefined, undefined, 32));
}

export function wcTopic(symKey: string): string {
  return bytesToHex(sha256(keyBytes(symKey)));
}

export function encodeWcEnvelope(message: string, symKey: string, senderPublicKey?: string): string {
  if (!message || utf8Size(message) > MAX_WC_MESSAGE_BYTES) {
    throw new Error('WalletConnect message is invalid');
  }
  const iv = randomBytes(12);
  const sealed = chacha20poly1305(keyBytes(symKey), iv).encrypt(new TextEncoder().encode(message));
  const prefix = senderPublicKey === undefined
    ? Uint8Array.of(0)
    : concatBytes(Uint8Array.of(1), keyBytes(senderPublicKey));
  return base64Encode(concatBytes(prefix, iv, sealed));
}

const MAX_ENCODED_CHARS = Math.ceil((MAX_WC_MESSAGE_BYTES + 61) / 3) * 4;

function openWcEnvelope(encoded: string, symKey: string, type: 0 | 1): string {
  if (encoded.length > MAX_ENCODED_CHARS) throw new Error('WalletConnect envelope is too large');
  const bytes = base64Decode(encoded);
  const offset = type === 0 ? 1 : 33;
  if (bytes[0] !== type || bytes.length < offset + 28) throw new Error('WalletConnect envelope is invalid');
  return decoder.decode(chacha20poly1305(keyBytes(symKey), bytes.subarray(offset, offset + 12))
    .decrypt(bytes.subarray(offset + 12)));
}

export function decodeWcEnvelope(encoded: string, symKey: string): string {
  return openWcEnvelope(encoded, symKey, 0);
}

export function decodeWcEnvelopeWithKey(
  encoded: string,
  secretKey: string,
  symKey?: string,
  expectedPublicKey?: string,
): string {
  if (encoded.length > MAX_ENCODED_CHARS) throw new Error('WalletConnect envelope is too large');
  const bytes = base64Decode(encoded);
  if (bytes[0] === 0) {
    if (!symKey) throw new Error('WalletConnect symmetric key is required');
    return openWcEnvelope(encoded, symKey, 0);
  }
  if (bytes[0] !== 1 || bytes.length < 61) throw new Error('WalletConnect envelope is invalid');
  const senderPublicKey = bytesToHex(bytes.subarray(1, 33));
  if (expectedPublicKey !== undefined && senderPublicKey !== expectedPublicKey.toLowerCase()) {
    throw new Error('WalletConnect envelope sender mismatch');
  }
  return openWcEnvelope(encoded, deriveWcSymKey(secretKey, senderPublicKey), 1);
}
