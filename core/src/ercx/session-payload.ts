import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeBase64Url } from './base64url.ts';
import { ERC_X_MAX_PAYLOAD_PART_CHARS } from './types.ts';
import { isErcXHex64 } from './validation.ts';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PARTS = 256;
const MAX_TRANSFERS = 4;
const MAX_COMPLETED = 64;
const TTL_MS = 120_000;
const REPLAY_MS = 900_000;
const MAX_CONSUMED = 4_096;
/** Aggregate serialized result bytes retained across completed transfers. */
const MAX_RESULT_BYTES = 4 * 1024 * 1024;
const DOMAIN = new TextEncoder().encode('ercx-payload-v1:parts');

interface Part {
  bytes: Uint8Array;
  hash: string;
}

interface Transfer {
  count: number;
  parts: Map<number, Part>;
  hashes: Map<number, string>;
  created: number;
  completedAt?: number;
  bytes: number;
  completed?: Promise<unknown>;
  commit?: { totalBytes: number; sha256: string; partsRoot: string };
  resultBytes?: number;
}

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error('ERC-X payload parameters are invalid');
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, min: number, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

function jsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value ?? null) ?? '').length;
  } catch {
    return MAX_RESULT_BYTES;
  }
}

/** Hash an unambiguous ordered list of part sizes and raw SHA-256 digests. */
export function payloadPartsRoot(parts: readonly Uint8Array[]): string {
  const preimage = new Uint8Array(DOMAIN.length + parts.length * 36);
  preimage.set(DOMAIN);
  const view = new DataView(preimage.buffer);
  parts.forEach((part, index) => {
    const offset = DOMAIN.length + index * 36;
    view.setUint32(offset, part.length);
    preimage.set(sha256(part), offset + 4);
  });
  return bytesToHex(sha256(preimage));
}

/** In-memory, per-session staging. Completed IDs remain for duplicate commit safety. */
export class ErcXPayloads {
  readonly #transfers = new Map<string, Transfer>();
  readonly #consumed = new Map<string, number>();
  #totalBytes = 0;
  #resultBytes = 0;

  constructor(readonly now: () => number = () => Date.now()) {}

  #prune(): void {
    const now = this.now();
    for (const [id, expires] of this.#consumed) {
      if (expires <= now) this.#consumed.delete(id);
    }
    for (const [id, transfer] of this.#transfers) {
      const since = transfer.completed ? transfer.completedAt ?? transfer.created : transfer.created;
      if (now - since < TTL_MS) continue;
      this.#transfers.delete(id);
      this.#totalBytes -= transfer.bytes;
      this.#resultBytes -= transfer.resultBytes ?? 0;
    }
  }

  part(value: unknown): { accepted: true } {
    const params = record(value, ['transfer', 'index', 'count', 'sha256', 'data']);
    const count = params.count as number;
    const index = params.index as number;
    const id = params.transfer as string;
    const expectedHash = params.sha256 as string;
    const data = params.data as string;
    if (!isErcXHex64(id) || !isErcXHex64(expectedHash) ||
        !integer(count, 1, MAX_PARTS) ||
        !integer(index, 0, count - 1) ||
        typeof data !== 'string' || data.length > ERC_X_MAX_PAYLOAD_PART_CHARS) {
      throw new Error('ERC-X payload part is invalid');
    }
    const bytes = decodeBase64Url(data);
    const hash = bytesToHex(sha256(bytes));
    if (!bytes.length || hash !== expectedHash) throw new Error('ERC-X payload part hash is invalid');
    this.#prune();
    if (this.#consumed.has(id) && !this.#transfers.has(id)) {
      throw new Error('ERC-X payload transfer was already consumed');
    }
    let transfer = this.#transfers.get(id);
    if (!transfer) {
      const active = [...this.#transfers.values()].filter((item) => !item.completed).length;
      if (active >= MAX_TRANSFERS) throw new Error('ERC-X payload slots exhausted');
      // Evicted completed replies still leave a time-bounded consumed marker.
      const completed = [...this.#transfers]
        .filter(([, item]) => item.completed)
        .sort((a, b) =>
          (a[1].completedAt ?? a[1].created) - (b[1].completedAt ?? b[1].created));
      while (completed.length >= MAX_COMPLETED) {
        const [oldest, item] = completed.shift()!;
        this.#transfers.delete(oldest);
        this.#totalBytes -= item.bytes;
        this.#resultBytes -= item.resultBytes ?? 0;
      }
      transfer = {
        count, parts: new Map(), hashes: new Map(), created: this.now(), bytes: 0,
      };
      this.#transfers.set(id, transfer);
    }
    if (transfer.count !== count) throw new Error('ERC-X payload part count changed');
    const previous = transfer.parts.get(index);
    if (previous) {
      if (previous.hash !== hash || previous.bytes.length !== bytes.length) {
        throw new Error('ERC-X payload part conflicts');
      }
      return { accepted: true };
    }
    if (transfer.completed) {
      // Completed transfers keep only hashes for duplicate-commit safety.
      if (transfer.hashes.get(index) === hash) return { accepted: true };
      throw new Error('ERC-X payload part conflicts');
    }
    if (this.#totalBytes + bytes.length > MAX_BYTES) {
      throw new Error('ERC-X payload budget exceeded');
    }
    transfer.parts.set(index, { bytes, hash });
    transfer.hashes.set(index, hash);
    transfer.bytes += bytes.length;
    this.#totalBytes += bytes.length;
    return { accepted: true };
  }

  async commit(
    value: unknown,
    deliver: (text: string) => Promise<unknown>,
  ): Promise<{ missing: number[] } | { result: unknown }> {
    const params = record(value, ['transfer', 'count', 'totalBytes', 'sha256', 'partsRoot']);
    const id = params.transfer as string;
    const count = params.count as number;
    const totalBytes = params.totalBytes as number;
    if (!isErcXHex64(id) || !isErcXHex64(params.sha256) ||
        !isErcXHex64(params.partsRoot) || !integer(count, 1, MAX_PARTS) ||
        !integer(totalBytes, 1, MAX_BYTES)) {
      throw new Error('ERC-X payload commit is invalid');
    }
    this.#prune();
    const transfer = this.#transfers.get(id);
    if (!transfer || transfer.count !== count) {
      throw new Error('ERC-X payload parts are missing');
    }
    if (transfer.completed) {
      const commit = transfer.commit!;
      if (commit.totalBytes !== totalBytes ||
          commit.sha256 !== (params.sha256 as string) ||
          commit.partsRoot !== (params.partsRoot as string)) {
        throw new Error('ERC-X payload commit conflicts with the completed transfer');
      }
      return { result: await this.#accountResult(transfer) };
    }
    const missing: number[] = [];
    const parts: Uint8Array[] = [];
    for (let index = 0; index < transfer.count; index++) {
      const part = transfer.parts.get(index);
      if (!part) missing.push(index);
      else parts.push(part.bytes);
    }
    if (missing.length) return { missing };
    if (transfer.bytes !== totalBytes ||
        payloadPartsRoot(parts) !== params.partsRoot) {
      throw new Error('ERC-X payload manifest does not match parts');
    }
    const bytes = new Uint8Array(transfer.bytes);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    if (bytesToHex(sha256(bytes)) !== params.sha256) {
      throw new Error('ERC-X payload hash does not match');
    }
    // The completed branch returned above. Reserve the ID before dispatch so
    // an identical concurrent commit shares this execution rather than rerunning it.
    if (this.#consumed.size >= MAX_CONSUMED) {
      throw new Error('ERC-X payload replay table is full');
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(bytes);
    this.#consumed.set(id, this.now() + REPLAY_MS);
    transfer.commit = {
      totalBytes, sha256: params.sha256 as string, partsRoot: params.partsRoot as string,
    };
    transfer.completed = Promise.resolve().then(() => deliver(text));
    transfer.completedAt = this.now();
    this.#totalBytes -= transfer.bytes;
    transfer.bytes = 0;
    transfer.parts.clear();
    const settled = await this.#accountResult(transfer);
    return { result: settled };
  }

  /** Account a completed response against the aggregate serialized budget once. */
  async #accountResult(transfer: Transfer): Promise<unknown> {
    const settled = await transfer.completed!;
    if (transfer.resultBytes === undefined) {
      transfer.resultBytes = jsonBytes(settled);
      this.#resultBytes += transfer.resultBytes;
      this.#trimResults();
    }
    return settled;
  }

  /** Drop the oldest cached responses until the aggregate result budget fits. */
  #trimResults(): void {
    if (this.#resultBytes <= MAX_RESULT_BYTES) return;
    const cached = [...this.#transfers]
      .filter(([, item]) => item.completed && item.resultBytes !== undefined)
      .sort((a, b) =>
        (a[1].completedAt ?? a[1].created) - (b[1].completedAt ?? b[1].created));
    for (const [id, item] of cached) {
      if (this.#resultBytes <= MAX_RESULT_BYTES) break;
      // Keep the original consumed expiry so trim pressure cannot extend the
      // replay window; the marker remains, so a retry fails without re-execution.
      if (!this.#consumed.has(id)) this.#consumed.set(id, this.now() + REPLAY_MS);
      this.#transfers.delete(id);
      this.#resultBytes -= item.resultBytes ?? 0;
    }
  }

  clear(): void {
    this.#transfers.clear();
    this.#consumed.clear();
    this.#totalBytes = 0;
    this.#resultBytes = 0;
  }
}
