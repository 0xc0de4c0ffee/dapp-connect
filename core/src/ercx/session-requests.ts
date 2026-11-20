import { ReceivedDedupe } from '../common/dedupe.ts';
import type { Pending } from './session-types.ts';

const MAX_TRACKED_IDS = 1_024;

/** Pending/completed request correlation and received-request dedupe. */
export class ErcXRequestTracker {
  #pending = new Map<number, Pending>();
  #completed = new Set<number>();
  #received: ReceivedDedupe;
  #nextId = 1;

  constructor(now: () => number = () => Date.now()) {
    this.#received = new ReceivedDedupe({ ttlMs: 900_000, max: 4_096, now });
  }

  get size(): number {
    return this.#pending.size;
  }

  nextId(): number {
    return this.#nextId++;
  }

  add(id: number, pending: Pending): void {
    this.#pending.set(id, pending);
  }

  take(id: number): Pending | undefined {
    const pending = this.#pending.get(id);
    if (pending) this.#pending.delete(id);
    return pending;
  }

  markCompleted(id: number): void {
    this.#completed.add(id);
    if (this.#completed.size > MAX_TRACKED_IDS) {
      this.#completed.delete(this.#completed.values().next().value!);
    }
  }

  hasCompleted(id: number): boolean {
    return this.#completed.has(id);
  }

  /** Time-bounded dedupe; a full table drops the new request. */
  markReceived(sender: string, id: number): boolean {
    return this.#received.mark(`${sender}:${id}`);
  }

  forget(id: number): void {
    this.#pending.delete(id);
  }

  rejectAll(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  clear(): void {
    this.#received.clear();
    this.#completed.clear();
  }
}
