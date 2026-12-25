/** ERC-X-specific channel capabilities layered over the generic connection contract. */

import type { ConnectionChannel } from '../common/contracts.ts';
import type { Envelope, Retention } from '../wire/types.ts';

/** Opaque signed envelope; only its preparing channel may publish it. */
export interface PreparedEvent {
  readonly id: string;
}

/** Supplied only after the complete selected envelope has been authenticated. */
export interface ReceiveMetadata {
  readonly eventId: string;
  readonly outerPubkey: string;
  readonly expiresAt?: number;
}

export interface StoredQueryResult {
  readonly sender: string;
  readonly plaintext: string;
  readonly metadata: ReceiveMetadata;
}

export interface Channel extends ConnectionChannel {
  prepareEvent?(recipient: string, plaintext: string, relays?: string[]): Promise<PreparedEvent>;
  publishPrepared?(prepared: PreparedEvent): Promise<void>;
  /** Fetch listed stored event IDs from the agreed relays; no live subscription. */
  queryStored?(
    relays: string[],
    ids: readonly string[],
    timeoutMs?: number,
  ): Promise<StoredQueryResult[]>;
  /** Existing two-argument handlers remain valid. */
  subscribeWithMetadata?(
    handler: (sender: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void;
  subscribeOnWithMetadata?(
    relays: string[],
    handler: (sender: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void;
  /** Size-check a candidate without publishing; required for adaptive chunk sizing. */
  canSend?(recipient: string, plaintext: string, relays?: string[]): Promise<boolean>;
  /** Relays admitted by the latest subscription after readiness. */
  admittedRelays?(relays: readonly string[]): string[];
  /** Optional envelope switch; applied before subscribing. */
  setEnvelope?(envelope: Envelope, retention?: Retention): void;
  /** Optional reconnect support; apply() activates the fresh transport key. */
  createRotation?(): { publicKey: string; apply(): void };
}
