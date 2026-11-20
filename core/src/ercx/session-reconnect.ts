import type { ErcXSessionState } from './types.ts';
import type { ErcXSessionStateReader } from './session-state.ts';

export interface ReconnectPlan {
  newRemotePubkey: string;
  relays: string[];
  overlap?: () => void;
}

export interface ReconnectOutgoing {
  cancel?: () => void;
}

interface ReconnectWaiter {
  resolve: (state: ErcXSessionState) => void;
  reject: (error: Error) => void;
}

/**
 * Reconnect coordination: outgoing proposal, incoming confirmation, overlap
 * subscription, timeout, and superseded-waiter bookkeeping.
 */
export class ErcXReconnectCoordinator {
  #incoming: ReconnectPlan | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #outgoing: ReconnectOutgoing | undefined;
  #waiters: ReconnectWaiter[] = [];

  constructor(readonly state: ErcXSessionStateReader) {}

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

  wait(): Promise<ErcXSessionState> {
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject });
    });
  }

  /** Drop overlap, timers, outgoing state, and reject pending waiters. */
  clear(error: Error): void {
    this.#incoming?.overlap?.();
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
