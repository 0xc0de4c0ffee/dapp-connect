import { randomBytes } from '@noble/hashes/utils.js';
import { ReceivedDedupe } from './common/dedupe.ts';
import type { Channel } from './transport/channel.ts';
import { encodeBase64Url } from './wire/base64url.ts';
import {
  MAX_PENDING,
  type SessionRequest,
  type SessionResponse,
} from './wire/types.ts';
import { parseResponse } from './wire/validation.ts';
import { timeoutOption } from './errors.ts';

const COMPLETED_TTL_MS = 900_000;
const MAX_COMPLETED_IDS = 4_096;

export interface Pending {
  resolve: (value: SessionResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Pending/completed request correlation and received-request dedupe. */
export class RequestTracker {
  #pending = new Map<number, Pending>();
  #held = new Map<number, Pending>();
  #completed = new Map<number, number>();
  #received: ReceivedDedupe;
  readonly #now: () => number;
  #nextId = 1;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
    this.#received = new ReceivedDedupe({ ttlMs: 900_000, max: 4_096, now });
  }

  #pruneCompleted(): void {
    const cutoff = this.#now() - COMPLETED_TTL_MS;
    for (const [id, at] of this.#completed) {
      if (at <= cutoff) this.#completed.delete(id);
    }
  }

  get size(): number {
    return this.#pending.size + this.#held.size;
  }

  get heldSize(): number {
    return this.#held.size;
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

  hasPending(id: number): boolean {
    return this.#pending.has(id);
  }

  hasHeld(id: number): boolean {
    return this.#held.has(id);
  }

  /**
   * Detach a pending call from ordinary response correlation while a chunked
   * response is assembled. The chunk manager owns the new deadline.
   */
  hold(id: number): boolean {
    const pending = this.#pending.get(id);
    if (!pending) return false;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    this.#held.set(id, pending);
    return true;
  }

  resolveHeld(id: number, response: SessionResponse): boolean {
    const pending = this.#held.get(id);
    if (!pending) return false;
    this.#held.delete(id);
    this.markCompleted(id);
    pending.resolve(response);
    return true;
  }

  rejectHeld(id: number, error: Error): boolean {
    const pending = this.#held.get(id);
    if (!pending) return false;
    this.#held.delete(id);
    this.markCompleted(id);
    pending.reject(error);
    return true;
  }

  markCompleted(id: number): void {
    this.#pruneCompleted();
    this.#completed.delete(id);
    this.#completed.set(id, this.#now());
    while (this.#completed.size > MAX_COMPLETED_IDS) {
      this.#completed.delete(this.#completed.keys().next().value!);
    }
  }

  hasCompleted(id: number): boolean {
    this.#pruneCompleted();
    const at = this.#completed.get(id);
    return at !== undefined && at > this.#now() - COMPLETED_TTL_MS;
  }

  /** Time-bounded dedupe; a full table drops the new request. */
  markReceived(sender: string, id: number): boolean {
    return this.#received.mark(`${sender}:${id}`);
  }

  forget(id: number): void {
    this.#pending.delete(id);
    this.#held.delete(id);
  }

  rejectAll(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    for (const pending of this.#held.values()) pending.reject(error);
    this.#pending.clear();
    this.#held.clear();
  }

  clear(): void {
    for (const pending of this.#pending.values()) clearTimeout(pending.timer);
    for (const pending of this.#held.values()) clearTimeout(pending.timer);
    this.#pending.clear();
    this.#held.clear();
    this.#received.clear();
    this.#completed.clear();
  }
}

export interface RpcOptions {
  channel: Channel;
  relays: () => string[];
  onTraffic: () => void;
  requestTimeoutMs: number;
  paddingBytes: number;
}

/** Number-id correlation and outbound RPC; sender binding remains the session's job. */
export class RpcExchange {
  readonly requests = new RequestTracker();
  constructor(readonly options: RpcOptions) {}

  send(recipient: string, method: string, params?: unknown,
    options: {
      chainId?: number | `0x${string}`;
      timeoutMs?: number;
      /** Invoked synchronously after the id is allocated, before publication. */
      onId?: (id: number) => void;
    } = {},
  ): Promise<SessionResponse> {
    this.options.onTraffic();
    if (this.requests.size >= MAX_PENDING) {
      return Promise.reject(new Error('has too many pending requests'));
    }
    const id = this.requests.nextId();
    try {
      options.onId?.(id);
    } catch (error) {
      return Promise.reject(error);
    }
    const request: SessionRequest = {
      id, method,
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
      ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
      ...(this.options.paddingBytes === 0 ? {} : {
        padding: encodeBase64Url(randomBytes(this.options.paddingBytes)),
      }),
    };
    const timeoutMs = timeoutOption(options.timeoutMs, this.options.requestTimeoutMs,
      'request timeout');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.forget(id);
        this.requests.markCompleted(id);
        reject(new Error(`request timed out: ${method}`));
      }, timeoutMs);
      this.requests.add(id, { resolve, reject, timer });
      const failed = (error: unknown) => {
        const pending = this.requests.take(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pending.reject(error instanceof Error ? error : new Error('send failed'));
      };
      try {
        const wire = JSON.stringify(request);
        void this.options.channel.send(recipient, wire, this.options.relays()).catch(failed);
      } catch (error) {
        // Serialization and synchronous channel errors must not leak a pending id.
        failed(error);
      }
    });
  }

  /** False only for an unknown response id; malformed response throws. */
  receiveResponse(record: Record<string, unknown>): boolean {
    const response = parseResponse(record);
    // A reserved chunked response owns this id; ordinary competing replies are
    // ignored rather than completing or closing the call.
    if (this.requests.hasHeld(response.id)) return true;
    const pending = this.requests.take(response.id);
    if (!pending) return this.requests.hasCompleted(response.id);
    this.requests.markCompleted(response.id);
    clearTimeout(pending.timer);
    pending.resolve(response);
    return true;
  }

  hasPending(id: number): boolean {
    return this.requests.hasPending(id);
  }

  hasHeld(id: number): boolean {
    return this.requests.hasHeld(id);
  }

  hold(id: number): boolean {
    return this.requests.hold(id);
  }

  resolveHeld(id: number, response: SessionResponse): boolean {
    return this.requests.resolveHeld(id, response);
  }

  rejectHeld(id: number, error: Error): boolean {
    return this.requests.rejectHeld(id, error);
  }
}
