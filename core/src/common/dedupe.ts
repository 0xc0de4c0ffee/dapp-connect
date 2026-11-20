/** Time-bounded request-ID deduplication with a hard capacity cap. */

export interface ReceivedDedupeOptions {
  ttlMs?: number;
  max?: number;
  now?: () => number;
}

export class ReceivedDedupe {
  readonly #ttlMs: number;
  readonly #max: number;
  readonly #now: () => number;
  readonly #seen = new Map<string, number>();

  constructor(options: ReceivedDedupeOptions = {}) {
    this.#ttlMs = options.ttlMs ?? 900_000;
    this.#max = options.max ?? 4_096;
    this.#now = options.now ?? Date.now;
    if (!Number.isSafeInteger(this.#ttlMs) || this.#ttlMs < 1 ||
        !Number.isSafeInteger(this.#max) || this.#max < 1) {
      throw new Error('Received-request dedupe options are invalid');
    }
  }

  get size(): number {
    return this.#seen.size;
  }

  /** True when the key is new; a full table drops the new key. */
  mark(key: string): boolean {
    if (typeof key !== 'string' || !key) throw new Error('Received-request key is invalid');
    const now = this.#now();
    const cutoff = now - this.#ttlMs;
    for (const [item, at] of this.#seen) {
      if (at <= cutoff) this.#seen.delete(item);
    }
    const existing = this.#seen.get(key);
    if (existing !== undefined && existing > cutoff) return false;
    if (this.#seen.size >= this.#max) return false;
    this.#seen.delete(key);
    this.#seen.set(key, now);
    return true;
  }

  clear(): void {
    this.#seen.clear();
  }
}
