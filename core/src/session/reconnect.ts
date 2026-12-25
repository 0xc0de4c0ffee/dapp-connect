import type { SessionState } from './types.ts';
import type { SessionStateReader } from './state.ts';
import { isHex64 } from '../wire/validation.ts';
import { normalizeRelays } from '../wire/uri.ts';
import { ProtocolError, closedParams } from '../errors.ts';
import { intersect } from './utils.ts';

const RECONNECT_RESULT = new Set(['relays']);

/** Stateless reconnect result validation: closed shape, proposed-relay membership, intersection. */
export function reconnectResult(value: unknown, proposed: readonly string[], local: string[]): string[] {
  const result = value as { relays?: unknown } | undefined;
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.keys(result).some((key) => !RECONNECT_RESULT.has(key))) {
    throw new Error('reconnect result is invalid');
  }
  const sessionRelays = normalizeRelays(result.relays as string[]);
  const allowed = new Set(proposed);
  if (sessionRelays.some((relay) => !allowed.has(relay))) {
    throw new Error('reconnect result is invalid');
  }
  return intersect(local, sessionRelays);
}

/** Stateless reconnect proposal validation: closed params, pubkey shape, relay intersection. */
export function reconnectProposal(value: unknown, current: string[], local: string[]): {
  pubkey: string; relays: string[];
} {
  const params = closedParams(value, ['pubkey', 'relays']);
  if (!isHex64(params.pubkey) ||
      (params.relays !== undefined && !Array.isArray(params.relays))) {
    throw new ProtocolError('reconnect request is invalid');
  }
  const requested = params.relays === undefined
    ? current : normalizeRelays(params.relays as string[]);
  let relays: string[];
  try { relays = intersect(local, requested); }
  catch {
    const empty = new Error('reconnect relay intersection is empty') as Error & { code?: number };
    empty.code = -32002;
    throw empty;
  }
  return { pubkey: params.pubkey as string, relays };
}

export interface ReconnectPlan {
  newRemotePubkey: string;
  relays: string[];
  overlap?: () => void;
}

export interface ReconnectOutgoing {
  cancel?: () => void;
}

interface ReconnectWaiter {
  resolve: (state: SessionState) => void;
  reject: (error: Error) => void;
}

/**
 * Reconnect coordination: outgoing proposal, incoming confirmation, overlap
 * subscription, timeout, and superseded-waiter bookkeeping.
 */
export class ReconnectCoordinator {
  #incoming: ReconnectPlan | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #outgoing: ReconnectOutgoing | undefined;
  #waiters: ReconnectWaiter[] = [];

  constructor(readonly state: SessionStateReader) {}

  get incoming(): ReconnectPlan | undefined {
    return this.#incoming;
  }

  get outgoing(): ReconnectOutgoing | undefined {
    return this.#outgoing;
  }

  beginOutgoing(): ReconnectOutgoing {
    const outgoing: ReconnectOutgoing = {};
    this.#outgoing = outgoing;
    return outgoing;
  }

  clearOutgoing(outgoing: ReconnectOutgoing): void {
    if (this.#outgoing === outgoing) this.#outgoing = undefined;
  }

  beginIncoming(plan: ReconnectPlan, timeoutMs: number, onTimeout: () => void): void {
    this.#incoming = plan;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      onTimeout();
    }, timeoutMs);
    this.#timer.unref?.();
  }

  /** Consume the incoming plan once the new remote confirms. */
  takeIncoming(): ReconnectPlan | undefined {
    const incoming = this.#incoming;
    if (!incoming) return undefined;
    this.#incoming = undefined;
    this.#clearTimer();
    return incoming;
  }

  /** Resolve waiters after an incoming reconnect wins the tie-break. */
  settle(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.resolve(this.state.snapshot);
  }

  wait(): Promise<SessionState> {
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject });
    });
  }

  /** Drop overlap, timers, outgoing state, and reject pending waiters. */
  clear(error: Error): void {
    // A throwing overlap teardown must not skip waiter rejection.
    try { this.#incoming?.overlap?.(); } catch { /* best-effort */ }
    this.#incoming = undefined;
    this.#clearTimer();
    this.#outgoing = undefined;
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
