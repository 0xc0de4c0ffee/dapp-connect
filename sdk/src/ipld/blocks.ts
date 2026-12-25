import { canonicalCidText, createCid, parseCid, RAW_CODEC, type Cid } from './cid.ts';

export const BLOCK_BYTES = 65_536;
export const MIN_CHUNK_BYTES = 4_096;
export const MAX_CHUNK_BYTES = 1_048_576;
export const MAX_BLOCK_BYTES = 2 * 1_048_576;
export const MAX_PAYLOAD_BYTES = 8 * 1_048_576;
export const MAX_PATH_SEGMENTS = 64;
export const MAX_PATH_BYTES = 8_192;

export interface StoredBlock {
  bytes: Uint8Array;
  codec: number;
}

/** Bounded LRU block store keyed by CID text. */
export class BlockStore {
  readonly #blocks = new Map<string, StoredBlock>();
  readonly #order: string[] = [];
  #bytes = 0;

  constructor(readonly maxBlocks = 512, readonly maxBytes = 128 * 1_048_576) {
    if (!Number.isSafeInteger(maxBlocks) || maxBlocks < 1) throw new Error('Block store limit is invalid');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Block store byte limit is invalid');
  }

  put(bytes: Uint8Array, codec = RAW_CODEC): Cid {
    if (bytes.length > MAX_BLOCK_BYTES || bytes.length > this.maxBytes) {
      throw new Error('Block is too large');
    }
    const cid = createCid(bytes, codec);
    if (this.#blocks.has(cid.text)) {
      this.#touch(cid.text);
      return cid;
    }
    const stored = Uint8Array.from(bytes);
    this.#blocks.set(cid.text, { bytes: stored, codec });
    this.#order.push(cid.text);
    this.#bytes += stored.length;
    this.#evict();
    return cid;
  }

  #key(text: string): string | undefined {
    try { return canonicalCidText(text); } catch { return undefined; }
  }

  get(text: string): StoredBlock | undefined {
    const key = this.#key(text);
    if (key === undefined) return undefined;
    const block = this.#blocks.get(key);
    if (!block) return undefined;
    this.#touch(key);
    return { bytes: Uint8Array.from(block.bytes), codec: block.codec };
  }

  has(text: string): boolean {
    const key = this.#key(text);
    return key === undefined ? false : this.#blocks.has(key);
  }

  size(): number {
    return this.#blocks.size;
  }

  clear(): void {
    this.#blocks.clear();
    this.#order.length = 0;
    this.#bytes = 0;
  }

  #touch(text: string): void {
    const index = this.#order.indexOf(text);
    if (index >= 0) this.#order.splice(index, 1);
    this.#order.push(text);
  }

  #evict(): void {
    while (this.#blocks.size > this.maxBlocks || this.#bytes > this.maxBytes) {
      const oldest = this.#order.shift();
      if (oldest === undefined) return;
      const block = this.#blocks.get(oldest);
      if (!block) continue;
      this.#blocks.delete(oldest);
      this.#bytes -= block.bytes.length;
    }
  }
}

export function chunkPayload(bytes: Uint8Array, chunkSize = BLOCK_BYTES): Uint8Array[] {
  if (bytes.length > MAX_PAYLOAD_BYTES) throw new Error('Payload is too large');
  if (!Number.isSafeInteger(chunkSize) || chunkSize < MIN_CHUNK_BYTES || chunkSize > MAX_CHUNK_BYTES) {
    throw new Error('Chunk size is invalid');
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return chunks;
}

export interface PayloadRef {
  cid: string;
  size: number;
}

export function encodeRef(cid: string): string {
  parseCid(cid);
  return `ipfs://${cid}`;
}

export function parseRef(value: string): { cid: string; path: string[] } {
  if (typeof value !== 'string' || !value.startsWith('ipfs://')) throw new Error('Payload reference is invalid');
  const rest = value.slice('ipfs://'.length);
  const [cidPart, ...segments] = rest.split('/');
  if (!cidPart) throw new Error('Payload reference is invalid');
  try {
    parseCid(cidPart);
  } catch {
    throw new Error('Payload reference is invalid');
  }
  if (segments.length > MAX_PATH_SEGMENTS || rest.length > MAX_PATH_BYTES) {
    throw new Error('Payload reference path is too large');
  }
  let path: string[];
  try {
    path = segments.filter((segment) => segment.length > 0).map((segment) => decodeURIComponent(segment));
  } catch {
    throw new Error('Payload reference is invalid');
  }
  return { cid: cidPart, path };
}

export interface PayloadDescriptor {
  v: 1;
  cid: string;
  size: number;
}

export function encodeDescriptor(ref: PayloadRef): string {
  parseCid(ref.cid);
  if (!Number.isSafeInteger(ref.size) || ref.size < 0 || ref.size > MAX_PAYLOAD_BYTES) {
    throw new Error('Payload descriptor is invalid');
  }
  const descriptor: PayloadDescriptor = { v: 1, cid: ref.cid, size: ref.size };
  return JSON.stringify(descriptor);
}

export function parseDescriptor(value: string): PayloadDescriptor {
  if (typeof value !== 'string' || value.length > 1_024) throw new Error('Payload descriptor is invalid');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Payload descriptor is invalid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Payload descriptor is invalid');
  }
  const { v, cid, size } = parsed as Record<string, unknown>;
  if (v !== 1 || typeof cid !== 'string' || !Number.isSafeInteger(size) ||
      (size as number) < 0 || (size as number) > MAX_PAYLOAD_BYTES) {
    throw new Error('Payload descriptor is invalid');
  }
  parseCid(cid);
  return { v: 1, cid, size: size as number };
}
