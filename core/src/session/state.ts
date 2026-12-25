import type { Envelope, Retention } from '../wire/types.ts';
import type { SessionState } from './types.ts';

export interface SessionBase {
  localRole: string;
  localPubkey: string;
  relays: string[];
  chainId: number;
  envelope: Envelope;
  retention: Retention;
}

/** Narrow dependency for collaborators that only need a state snapshot. */
export interface SessionStateReader {
  readonly snapshot: SessionState;
}

type StatePatch = Partial<Omit<SessionState, 'status' | 'localRole' | 'localPubkey'>>;

/** Formal session lifecycle: idle → connecting → active ⇄ reconnecting → closed. */
export class SessionStateMachine {
  #state: SessionState;

  constructor(base: SessionBase) {
    this.#state = {
      status: 'idle', ...base, relays: [...base.relays],
    };
  }

  get status(): SessionState['status'] {
    return this.#state.status;
  }

  get snapshot(): SessionState {
    return structuredClone(this.#state);
  }

  toConnecting(patch: StatePatch = {}): void {
    if (this.#state.status !== 'idle') throw new Error('session is not idle');
    this.#state = { ...this.#state, ...patch, status: 'connecting' };
  }

  toActive(fields: {
    remotePubkey: string;
    remoteRole: string;
    relays: string[];
    chainId: number;
  }): void {
    if (this.#state.status !== 'connecting') throw new Error('session is not connecting');
    this.#state = {
      ...this.#state,
      status: 'active',
      remotePubkey: fields.remotePubkey,
      remoteRole: fields.remoteRole,
      relays: [...fields.relays],
      chainId: fields.chainId,
    };
  }

  beginOutgoingReconnect(localPubkey: string, relays: string[]): void {
    if (this.#state.status !== 'active') throw new Error('session is not active');
    this.#state = {
      ...this.#state, status: 'reconnecting', localPubkey, relays: [...relays],
    };
  }

  beginIncomingReconnect(): void {
    if (this.#state.status !== 'active') throw new Error('session is not active');
    this.#state = { ...this.#state, status: 'reconnecting' };
  }

  finishReconnecting(fields: { remotePubkey: string; relays: string[] }): void {
    if (this.#state.status !== 'reconnecting') throw new Error('session is not reconnecting');
    this.#state = {
      ...this.#state,
      status: 'active',
      remotePubkey: fields.remotePubkey,
      relays: [...fields.relays],
    };
  }

  update(patch: StatePatch & { localPubkey?: string }): void {
    if (this.#state.status === 'closed') throw new Error('session is closed');
    this.#state = {
      ...this.#state,
      ...patch,
      ...(patch.relays === undefined ? {} : { relays: [...patch.relays] }),
    };
  }

  toIdle(base: SessionBase): void {
    this.#state = { status: 'idle', ...base, relays: [...base.relays] };
  }

  toClosed(): void {
    this.#state = { ...this.#state, status: 'closed' };
  }
}
