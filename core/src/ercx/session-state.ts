import type { ErcXEnvelope, ErcXRetention, ErcXSessionState } from './types.ts';

export interface ErcXSessionBase {
  localRole: string;
  localPubkey: string;
  relays: string[];
  chainId: number;
  envelope: ErcXEnvelope;
  retention: ErcXRetention;
}

/** Narrow dependency for collaborators that only need a state snapshot. */
export interface ErcXSessionStateReader {
  readonly snapshot: ErcXSessionState;
}

type StatePatch = Partial<Omit<ErcXSessionState, 'status' | 'localRole' | 'localPubkey'>>;

/** Formal ERC-X session lifecycle: idle → connecting → active ⇄ reconnecting → closed. */
export class ErcXSessionStateMachine {
  #state: ErcXSessionState;

  constructor(base: ErcXSessionBase) {
    this.#state = {
      status: 'idle', ...base, relays: [...base.relays],
    };
  }

  get status(): ErcXSessionState['status'] {
    return this.#state.status;
  }

  get snapshot(): ErcXSessionState {
    return structuredClone(this.#state);
  }

  toConnecting(patch: StatePatch = {}): void {
    if (this.#state.status !== 'idle') throw new Error('ERC-X session is not idle');
    this.#state = { ...this.#state, ...patch, status: 'connecting' };
  }

  toActive(fields: {
    remotePubkey: string;
    remoteRole: string;
    relays: string[];
    chainId: number;
  }): void {
    if (this.#state.status !== 'connecting') throw new Error('ERC-X session is not connecting');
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
    if (this.#state.status !== 'active') throw new Error('ERC-X session is not active');
    this.#state = {
      ...this.#state, status: 'reconnecting', localPubkey, relays: [...relays],
    };
  }

  beginIncomingReconnect(): void {
    if (this.#state.status !== 'active') throw new Error('ERC-X session is not active');
    this.#state = { ...this.#state, status: 'reconnecting' };
  }

  finishReconnecting(fields: { remotePubkey: string; relays: string[] }): void {
    if (this.#state.status !== 'reconnecting') throw new Error('ERC-X session is not reconnecting');
    this.#state = {
      ...this.#state,
      status: 'active',
      remotePubkey: fields.remotePubkey,
      relays: [...fields.relays],
    };
  }

  update(patch: StatePatch & { localPubkey?: string }): void {
    if (this.#state.status === 'closed') throw new Error('ERC-X session is closed');
    this.#state = {
      ...this.#state,
      ...patch,
      ...(patch.relays === undefined ? {} : { relays: [...patch.relays] }),
    };
  }

  toIdle(base: ErcXSessionBase): void {
    this.#state = { status: 'idle', ...base, relays: [...base.relays] };
  }

  toClosed(): void {
    this.#state = { ...this.#state, status: 'closed' };
  }
}
