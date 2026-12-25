import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { varint as multivarint } from 'multiformats';
import { base32 as multibase32 } from 'multiformats/bases/base32';
import { base36 as multibase36 } from 'multiformats/bases/base36';
import { CID } from 'multiformats/cid';
import { create as createDigest } from 'multiformats/hashes/digest';

/** Minimal CIDv1 support: raw and dag-cbor, sha2-256, base36/base32 text. */
export const RAW_CODEC = 0x55;
export const DAG_CBOR_CODEC = 0x71;
export const DAG_PB_CODEC = 0x70;
export const SHA2_256 = 0x12;

export interface Cid {
  /** Binary CIDv1 bytes. */
  bytes: Uint8Array;
  /** Multibase text; base36 (`k…`) by default. */
  text: string;
  codec: number;
}

export function varint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Varint is invalid');
  const length = multivarint.encodingLength(value);
  if (length > 9) throw new Error('Varint is too large');
  const out = new Uint8Array(length);
  multivarint.encodeTo(value, out, 0);
  return out;
}

export function readVarint(bytes: Uint8Array, offset = 0): { value: number; offset: number } {
  if (!(bytes instanceof Uint8Array) || offset < 0 || offset >= bytes.length) {
    throw new Error('Varint is truncated');
  }
  try {
    const [value, length] = multivarint.decode(bytes, offset);
    if (!Number.isSafeInteger(value)) throw new Error('Varint is too large');
    return { value, offset: offset + length };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/minimally|canonical/i.test(message)) throw new Error('Varint is not canonical');
    if (/too long/i.test(message)) throw new Error('Varint is too large');
    throw new Error('Varint is truncated');
  }
}

export function base36(bytes: Uint8Array): string {
  return multibase36.encode(bytes).slice(multibase36.prefix.length);
}

export function base32(bytes: Uint8Array): string {
  return multibase32.encode(bytes).slice(multibase32.prefix.length);
}

function validateCid(cid: CID): { codec: number; digest: Uint8Array } {
  if (cid.version !== 1) throw new Error('CID version is unsupported');
  if (!Number.isSafeInteger(cid.code) || cid.code < 0) throw new Error('CID codec is invalid');
  if (cid.multihash.code !== SHA2_256) throw new Error('CID hash is unsupported');
  if (cid.multihash.size !== 32 || cid.multihash.digest.length !== 32) {
    throw new Error('CID digest is invalid');
  }
  return { codec: cid.code, digest: cid.multihash.digest };
}

function decodeBinary(bytes: Uint8Array): CID {
  try {
    return CID.decode(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/minimally|canonical/i.test(message)) throw new Error('CID bytes are not canonical');
    throw new Error('CID version is unsupported');
  }
}

export function createCid(bytes: Uint8Array, codec = RAW_CODEC): Cid {
  if (!Number.isSafeInteger(codec) || codec < 0) throw new Error('CID codec is invalid');
  return cidFromDigest(sha256(bytes), codec);
}

/** Build a CIDv1 from an existing 32-byte sha2-256 digest. */
export function cidFromDigest(digest: Uint8Array, codec = RAW_CODEC): Cid {
  if (!Number.isSafeInteger(codec) || codec < 0) throw new Error('CID codec is invalid');
  if (digest.length !== 32) throw new Error('CID digest is invalid');
  const cid = CID.create(1, codec, createDigest(SHA2_256, digest));
  return { bytes: cid.bytes, text: cid.toString(multibase36), codec };
}

/** Validate binary CIDv1 bytes and derive their base36 text form. */
export function cidFromBytes(bytes: Uint8Array): Cid {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('CID bytes are invalid');
  const cid = decodeBinary(bytes);
  validateCid(cid);
  return { bytes: Uint8Array.from(cid.bytes), text: cid.toString(multibase36), codec: cid.code };
}

/** Canonical base32 (b…) text for a CID, as used by IPFS. */
export function cidBase32(cid: Cid): string {
  return `b${base32(cid.bytes)}`;
}

export function parseCid(text: string): { codec: number; digest: Uint8Array } {
  if (typeof text !== 'string' || text.length < 2 || text.length > 128) {
    throw new Error('CID text is invalid');
  }
  const multibase = text[0];
  const decoder = multibase === 'k' ? multibase36
    : multibase === 'b' ? multibase32
      : (() => { throw new Error('CID multibase is unsupported'); })();
  let binary: Uint8Array;
  try {
    binary = decoder.decode(text);
  } catch {
    throw new Error('CID text is not canonical');
  }
  if (decoder.encode(binary) !== text) throw new Error('CID text is not canonical');
  const version = readVarint(binary, 0);
  if (version.value !== 1) {
    throw new Error(binary[0] === 0 ? 'CID text is not canonical' : 'CID version is unsupported');
  }
  const cid = decodeBinary(binary);
  return validateCid(cid);
}

/** Canonical base36 key for a CID in either accepted text form. */
export function canonicalCidText(text: string): string {
  const parsed = parseCid(text);
  return cidFromDigest(parsed.digest, parsed.codec).text;
}

export function cidHex(cid: Cid): string {
  return bytesToHex(cid.bytes);
}

export { hexToBytes };
