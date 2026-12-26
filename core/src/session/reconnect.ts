import type { SessionState } from './types.ts';
import type { SessionStateReader } from './state.ts';
import { isPqSuite, type PqAcceptReply, type PqConnectOffer, type PqSuite } from '../wire/pq.ts';
import { isHex64 } from '../wire/validation.ts';
import { normalizeRelays } from '../wire/uri.ts';
import { ProtocolError, closedParams } from '../errors.ts';
import { intersect } from './utils.ts';

const RECONNECT_RESULT = new Set(['relays', 'pq']);

/** Stateless reconnect result validation: closed shape, proposed-relay membership, intersection, and PQ parity. */
export function reconnectResult(
  value: unknown,
  proposed: readonly string[],
  local: string[],
  expectedPqSuite?: PqSuite,
): { relays: string[]; pq?: PqAcceptReply } {
  const result = value as { relays?: unknown; pq?: unknown } | undefined;
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.keys(result).some((key) => !RECONNECT_RESULT.has(key))) {
    throw new Error('reconnect result is invalid');
  }
  let pq: PqAcceptReply | undefined;
  if (expectedPqSuite !== undefined) {
    const reply = result.pq as Partial<PqAcceptReply> | undefined;
    if (!reply || typeof reply !== 'object' || Array.isArray(reply) ||
        Object.keys(reply).some((key) => key !== 'suite' && key !== 'ct') ||
        reply.suite !== expectedPqSuite || typeof reply.ct !== 'string' || !reply.ct) {
      throw new Error('reconnect result is invalid');
    }
    pq = { suite: reply.suite, ct: reply.ct };
  } else if (result.pq !== undefined) {
    throw new Error('reconnect result is invalid');
  }
  const sessionRelays = normalizeRelays(result.relays as string[]);
  const allowed = new Set(proposed);
  if (sessionRelays.some((relay) => !allowed.has(relay))) {
    throw new Error('reconnect result is invalid');
  }
  return { relays: intersect(local, sessionRelays), ...(pq === undefined ? {} : { pq }) };
}

/** Stateless reconnect proposal validation: closed params, pubkey shape, relay intersection, and PQ parity. */
export function reconnectProposal(
  value: unknown,
  current: string[],
  local: string[],
  expectedPqSuite?: PqSuite,
): { pubkey: string; relays: string[]; pq?: PqConnectOffer } {
  const params = closedParams(value, ['pubkey', 'relays', 'pq']);
  if (!isHex64(params.pubkey) ||
      (params.relays !== undefined && !Array.isArray(params.relays))) {
    throw new ProtocolError('reconnect request is invalid');
  }
  let pq: PqConnectOffer | undefined;
  if (expectedPqSuite !== undefined) {
    const offer = params.pq as Partial<PqConnectOffer> | undefined;
    if (!offer || typeof offer !== 'object' || Array.isArray(offer) ||
        Object.keys(offer).some((key) => key !== 'suite' && key !== 'ek') ||
        !isPqSuite(offer.suite) || offer.suite !== expectedPqSuite ||
        typeof offer.ek !== 'string' || !offer.ek) {
      throw new ProtocolError('reconnect request is invalid');
    }
    pq = { suite: offer.suite, ek: offer.ek };
  } else if (params.pq !== undefined) {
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
  return {
    pubkey: params.pubkey as string,
    relays,
    ...(pq === undefined ? {} : { pq }),
  };
}

export interface ReconnectPlan {
  newRemotePubkey: string;
  relays: string[];
  overlap?: () => void;
  nextPqSendKey?: Uint8Array;
  nextPqRecvKey?: Uint8Array;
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
    this.#incoming?.nextPqSendKey?.fill(0);
    this.#incoming?.nextPqRecvKey?.fill(0);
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
