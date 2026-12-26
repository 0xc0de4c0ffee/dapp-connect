/**
 * Single-pass binary inner chunk framing and bounded opt-in decompression
 * for `connect=v1` research. Avoids double-base64 expansion inside encrypted
 * Nostr events and enforces strict anti-zip-bomb caps.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { MAX_CHUNK_BYTES, MAX_CHUNK_EVENTS } from './types.ts';

export const BINARY_CHUNK_VERSION = 1;
export const CHUNK_FLAG_NONE = 0x00;
export const CHUNK_FLAG_DEFLATE_RAW = 0x01;
export const MAX_DECOMPRESSION_RATIO = 16;

export interface BinaryChunkFrame {
  index: number;
  flags: number;
  bytes: Uint8Array;
}

/** Encode `[version=1 (1B) ‖ flags (1B) ‖ index (uint16be) ‖ raw_bytes]`. */
export function encodeBinaryChunkFrame(
  index: number,
  bytes: Uint8Array,
  flags = CHUNK_FLAG_NONE,
): Uint8Array {
  if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_CHUNK_EVENTS) {
    throw new Error('chunk index is invalid');
  }
  if (!Number.isSafeInteger(flags) || flags < 0 || flags > 0xff ||
      (flags & ~CHUNK_FLAG_DEFLATE_RAW) !== 0) {
    throw new Error('chunk flags are invalid');
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_CHUNK_BYTES) {
    throw new Error('chunk bytes are invalid');
  }
  const frame = new Uint8Array(4 + bytes.length);
  frame[0] = BINARY_CHUNK_VERSION;
  frame[1] = flags;
  frame[2] = (index >> 8) & 0xff;
  frame[3] = index & 0xff;
  frame.set(bytes, 4);
  return frame;
}

/** Decode and validate a single-pass binary inner chunk frame. */
export function decodeBinaryChunkFrame(frame: Uint8Array): BinaryChunkFrame {
  if (!(frame instanceof Uint8Array) || frame.length < 5) {
    throw new Error('chunk frame is invalid');
  }
  if (frame[0] !== BINARY_CHUNK_VERSION) {
    throw new Error('chunk frame version is unsupported');
  }
  const flags = frame[1]!;
  if ((flags & ~CHUNK_FLAG_DEFLATE_RAW) !== 0) {
    throw new Error('chunk flags are invalid');
  }
  const index = (frame[2]! << 8) | frame[3]!;
  if (index >= MAX_CHUNK_EVENTS) {
    throw new Error('chunk index is invalid');
  }
  return {
    index,
    flags,
    bytes: frame.subarray(4),
  };
}

/** Compress non-secret bulk chunk bytes with raw DEFLATE (no gzip/zlib headers). */
export function compressBulkChunk(rawBytes: Uint8Array): Uint8Array {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length === 0 || rawBytes.length > MAX_CHUNK_BYTES) {
    throw new Error('chunk payload exceeds the byte limit');
  }
  return new Uint8Array(deflateRawSync(rawBytes));
}

/**
 * Decompress a bounded `deflate-raw` bulk chunk with strict anti-zip-bomb caps:
 * enforces `expectedRawBytes <= MAX_CHUNK_BYTES`, `maxOutputLength`, exact
 * uncompressed byte length, and a maximum expansion ratio.
 */
export function decompressBoundedChunk(
  wireBytes: Uint8Array,
  expectedRawBytes: number,
  maxRatio = MAX_DECOMPRESSION_RATIO,
): Uint8Array {
  if (!(wireBytes instanceof Uint8Array) || wireBytes.length === 0) {
    throw new Error('compressed chunk is empty');
  }
  if (!Number.isSafeInteger(expectedRawBytes) || expectedRawBytes < 1 ||
      expectedRawBytes > MAX_CHUNK_BYTES) {
    throw new Error('chunk raw byte length is invalid');
  }
  if (!Number.isFinite(maxRatio) || maxRatio < 1) {
    throw new Error('decompression ratio bound is invalid');
  }
  if (expectedRawBytes > wireBytes.length * maxRatio) {
    throw new Error('compressed chunk exceeds expansion ratio limit');
  }
  let output: Buffer;
  try {
    output = inflateRawSync(wireBytes, { maxOutputLength: expectedRawBytes });
  } catch {
    throw new Error('compressed chunk is invalid or exceeds size limit');
  }
  if (output.length !== expectedRawBytes) {
    throw new Error('decompressed chunk length does not match descriptor');
  }
  return new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
}
