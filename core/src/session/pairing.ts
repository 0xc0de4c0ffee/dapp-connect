import {
  MAX_EARLY_REQUESTS,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';
import type { SessionState } from './types.ts';

export interface PendingConnect {
  relays: string[];
  chainId: number;
  role: string;
  methods?: string[];
}
export interface EarlyRequest { sender: string; payload: string }
export type PairingPublication =
  | { kind: 'activate'; pending: PendingConnect }
  | { kind: 'confirm'; early: EarlyRequest[] }
  | undefined;
interface ActiveWaiter {
  resolve: (state: SessionState) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Pairing-attempt state: claimable invite secret, early-request buffering,
 * session waiters, and the single bounded deadline covering both the
 * unanswered-invite and claimed-confirmation windows. Transport and peer
 * decisions stay in the endpoint.
 */
export class Pairing {
  inviteSecret: string | undefined;
  inviteExpiry: number | undefined;
  connectChainId: number;
  pending: PendingConnect | undefined;
  attempt: string | undefined;
  replyPublished = false;
  #early: EarlyRequest[] = [];
  #waiters: ActiveWaiter[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  constructor(chainId: number) { this.connectChainId = chainId; }
  startInvite(secret: string, expiry: number | undefined): void {
    this.inviteSecret = secret;
    this.inviteExpiry = expiry;
  }
  claim(): void { this.inviteSecret = undefined; }
  armInvite(secret: string, timeoutMs: number, onExpire: () => void): void {
    this.clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.inviteSecret === secret) onExpire();
    }, timeoutMs);
  }
  beginConfirmation(sender: string, pending: PendingConnect,
    timeoutMs: number, onExpire: () => void): void {
    this.pending = pending;
    this.attempt = sender;
    this.replyPublished = false;
    this.clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.pending && this.attempt === sender) onExpire();
    }, timeoutMs);
  }
  finish(): PendingConnect | undefined {
    this.clearTimer();
    const pending = this.pending;
    this.pending = undefined;
    // Clearing the attempt keeps a delayed publication from a finished or
    // replaced attempt out of the pairing transitions.
    this.attempt = undefined;
    this.replyPublished = false;
    return pending;
  }
  bufferEarly(sender: string, payload: string, remote: string | undefined): void {
    if (remote && sender === remote && this.#early.length < MAX_EARLY_REQUESTS) {
      this.#early.push({ sender, payload });
    }
  }
  releaseConfirmation(): EarlyRequest[] {
    this.replyPublished = true;
    const ready: EarlyRequest[] = [];
    this.#early = this.#early.filter((item) => {
      if ((JSON.parse(item.payload) as { method?: string }).method !== 'session_capabilities') return true;
      ready.push(item);
      return false;
    });
    return ready;
  }
  afterPublished(request: SessionRequest, response: SessionResponse,
    attempt: string | undefined,
  ): PairingPublication {
    if (request.method === 'session_capabilities' && this.pending &&
        attempt === this.attempt && !response.error) {
      const pending = this.finish();
      return pending ? { kind: 'activate', pending } : undefined;
    }
    if (request.method === 'session_connect' && !response.error && attempt === this.attempt) {
      return { kind: 'confirm', early: this.releaseConfirmation() };
    }
    return undefined;
  }
  /** Resolve session waiters without draining the early-request buffer. */
  resolveWaiters(state: SessionState): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(state);
    }
  }
  activate(state: SessionState): EarlyRequest[] {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(state);
    }
    const early = this.#early;
    this.#early = [];
    return early;
  }
  wait(timeoutMs: number, onLastTimeout: () => void): Promise<SessionState> {
    return new Promise((resolve, reject) => {
      const waiter: ActiveWaiter = {
        resolve, reject,
        timer: setTimeout(() => {
          const index = this.#waiters.indexOf(waiter);
          if (index >= 0) this.#waiters.splice(index, 1);
          if (this.pending && this.#waiters.length === 0) onLastTimeout();
          reject(new Error('session timed out'));
        }, timeoutMs),
      };
      this.#waiters.push(waiter);
    });
  }
  rejectWaiters(error: Error): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.reject(error); }
  }
  clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  clear(): void {
    this.clearTimer();
    this.inviteSecret = undefined;
    this.inviteExpiry = undefined;
    this.#early = [];
    this.pending = undefined;
    this.attempt = undefined;
    this.replyPublished = false;
  }
}
