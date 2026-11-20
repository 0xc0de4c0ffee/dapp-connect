import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils.js';

/** Minimal CIDv1 support: raw and dag-cbor, sha2-256, base36/base32 text. */
export const RAW_CODEC = 0x55;
export const DAG_CBOR_CODEC = 0x71;
export const DAG_PB_CODEC = 0x70;
export const SHA2_256 = 0x12;
const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export interface Cid {
  /** Binary CIDv1 bytes. */
  bytes: Uint8Array;
  /** Multibase text; base36 (`k…`) by default. */
  text: string;
  codec: number;
}

export function varint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Varint is invalid');
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return Uint8Array.from(out);
}

export function readVarint(bytes: Uint8Array, offset = 0): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < bytes.length) {
    const byte = bytes[index++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) throw new Error('Varint is too large');
    if ((byte & 0x80) === 0) return { value, offset: index };
    shift += 7;
  }
  throw new Error('Varint is truncated');
}

function bigIntBase(bytes: Uint8Array, alphabet: string): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  const base = BigInt(alphabet.length);
  if (value === 0n) return alphabet[0]!;
  let out = '';
  while (value > 0n) {
    out = alphabet[Number(value % base)]! + out;
    value /= base;
  }
  return out;
}

function baseToBytes(text: string, alphabet: string): Uint8Array {
  let value = 0n;
  const base = BigInt(alphabet.length);
  for (const char of text) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error('CID text is invalid');
    value = value * base + BigInt(digit);
  }
  const out: number[] = [];
  while (value > 0n) {
    out.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  return Uint8Array.from(out);
}

export function base36(bytes: Uint8Array): string {
  return bigIntBase(bytes, BASE36);
}

export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const digit = BASE32.indexOf(char);
    if (digit < 0) throw new Error('CID text is invalid');
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export function createCid(bytes: Uint8Array, codec = RAW_CODEC): Cid {
  if (!Number.isSafeInteger(codec) || codec < 0) throw new Error('CID codec is invalid');
  return cidFromDigest(sha256(bytes), codec);
}

/** Build a CIDv1 from an existing 32-byte sha2-256 digest. */
export function cidFromDigest(digest: Uint8Array, codec = RAW_CODEC): Cid {
  if (!Number.isSafeInteger(codec) || codec < 0) throw new Error('CID codec is invalid');
  if (digest.length !== 32) throw new Error('CID digest is invalid');
  const binary = concatBytes(varint(1), varint(codec), varint(SHA2_256), varint(32), digest);
  return { bytes: binary, text: `k${base36(binary)}`, codec };
}

/** Validate binary CIDv1 bytes and derive their base36 text form. */
export function cidFromBytes(bytes: Uint8Array): Cid {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('CID bytes are invalid');
  const text = `k${base36(bytes)}`;
  const { codec } = parseCid(text);
  return { bytes: Uint8Array.from(bytes), text, codec };
}

/** Canonical base32 (b…) text for a CID, as used by IPFS. */
export function cidBase32(cid: Cid): string {
  return `b${base32(cid.bytes)}`;
}

export function parseCid(text: string): { codec: number; digest: Uint8Array } {
  if (typeof text !== 'string' || text.length < 2) throw new Error('CID text is invalid');
  const [multibase, body] = [text[0]!, text.slice(1)];
  const binary = multibase === 'k' ? baseToBytes(body, BASE36)
    : multibase === 'b' ? base32Decode(body)
      : (() => { throw new Error('CID multibase is unsupported'); })();
  const canonical = multibase === 'k' ? `k${base36(binary)}` : `b${base32(binary)}`;
  if (text !== canonical) throw new Error('CID text is not canonical');
  const version = readVarint(binary, 0);
  if (version.value !== 1) throw new Error('CID version is unsupported');
  const codec = readVarint(binary, version.offset);
  const hash = readVarint(binary, codec.offset);
  if (hash.value !== SHA2_256) throw new Error('CID hash is unsupported');
  const length = readVarint(binary, hash.offset);
  if (length.value !== 32 || binary.length !== length.offset + 32) throw new Error('CID digest is invalid');
  return { codec: codec.value, digest: binary.subarray(length.offset) };
}

export function cidHex(cid: Cid): string {
  return bytesToHex(cid.bytes);
}

export { hexToBytes };
