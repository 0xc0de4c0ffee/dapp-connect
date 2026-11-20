/** Protocol-neutral core contracts and bounds. */

import type { EventTemplate, VerifiedEvent } from 'nostr-tools';

export const HEX_32 = /^[0-9a-f]{64}$/;
export const MAX_JSON_BYTES = 65_536;
export const MAX_PARAM_BYTES = 16_384;
export const MAX_URI_LENGTH = 8_192;

/** Application-owned NIP-42 signer; core never stores account keys. */
export type NostrAuthSigner = (template: EventTemplate) => VerifiedEvent | Promise<VerifiedEvent>;

export interface ConnectionChannel {
  send(recipientPubkey: string, payload: string, relays?: string[]): Promise<void>;
  subscribe(handler: (senderPubkey: string, payload: string) => void): () => void;
  /** Optional subscription on a distinct relay set for reconnect overlap. */
  subscribeOn?(relays: string[], handler: (senderPubkey: string, payload: string) => void): () => void;
  /** Resolves when current subscriptions are active on their relays. */
  ready?(): Promise<void>;
  setRelays?(relays: string[]): void;
}

/** Generic request surface implemented by the libs (EVM, sign, msg, pay). */
export interface Requester {
  request(request: {
    method: string;
    params?: readonly unknown[] | object;
    /** Envelope chain context; never part of an EIP-1474 transaction object. */
    chainId?: number | `0x${string}`;
  }): Promise<unknown>;
}
