/** ERC-X wire types; standard NIP-46 is an optional SDK protocol. */

import { GiftWrap, NostrConnect, Seal } from 'nostr-tools/kinds';

export const ERC_X_VERSION = '1';
/** NIP-59 rumor kind, shared with standard NIP-46 requests (NIP-01 kind table). */
export const ERC_X_RUMOR_KIND = NostrConnect;
/** Direct NIP-44 events reuse the standard NIP-46 kind. */
export const ERC_X_DIRECT_KIND = NostrConnect;
export const ERC_X_SEAL_KIND = Seal;
/** ERC-X-specific ephemeral wrap; NIP-59 and `nostr-tools` only build `1059`. */
export const ERC_X_EPHEMERAL_GIFT_WRAP_KIND = 21_059;
export const ERC_X_STORED_GIFT_WRAP_KIND = GiftWrap;
export const ERC_X_MAX_URI_BYTES = 4_096;
export const ERC_X_MAX_METHODS = 64;
export const ERC_X_MAX_BATCH = 32;
export const ERC_X_MAX_PENDING = 256;
export const ERC_X_MAX_EXPIRY_SECONDS = 600;
/** Raw bytes whose base64url encoding fits the 4096-byte `padding` field. */
export const ERC_X_MAX_PADDING_BYTES = 3_072;
/** Maximum stored NIP-59 retention requested by an ERC-X peer. */
export const ERC_X_MAX_RETENTION_SECONDS = 300;
export const ERC_X_STORED_REPLAY_LIMIT = 100;
/** NIP-59 recommends randomizing outer timestamps up to two days into the past. */
export const ERC_X_MAX_PAST_SECONDS = 2 * 24 * 60 * 60;
/** Direct NIP-44 events are always fresh: replayed sends must not re-execute. */
export const ERC_X_DIRECT_MAX_PAST_SECONDS = 600;
/** Small allowance for clock skew; future-dated wraps are otherwise rejected. */
export const ERC_X_MAX_FUTURE_SECONDS = 300;
/** Requests buffered while `connecting` for an already bound peer. */
export const ERC_X_MAX_EARLY_REQUESTS = 32;
/** Canonical base64url characters per staged payload part (about 18 KiB raw). */
export const ERC_X_MAX_PAYLOAD_PART_CHARS = 24_000;

/** `web3` is the explicitly named pre-draft profile; `dapp` is the draft EVM profile. */
export type ErcXScheme = 'web3' | 'dapp' | 'whisper';
export type ErcXEnvelope = 'nip59' | 'nip44';
/** Stored-wrapper lifetime in seconds. `0` selects no stored wrapper. */
export type ErcXRetention = number;
export type ErcXHex64 = string;
export type ErcXChainId = number | `0x${string}`;

export interface ErcXRequest {
  id: number;
  method: string;
  chainId?: ErcXChainId;
  params?: readonly unknown[] | Record<string, unknown>;
  /** Optional opaque padding. Receivers MUST ignore it. */
  padding?: string;
}

export type ErcXResponse =
  | { id: number; result: unknown; error?: never; padding?: string }
  | { id: number; result?: never; error: ErcXError; padding?: string };

export interface ErcXError {
  code: number;
  message: string;
  data?: unknown;
}

export interface ErcXConnectorUri {
  scheme: ErcXScheme;
  authority: string;
  /** Connection default chain; `1` when the URI omits a suffix. */
  chainId: number;
  role: string;
  secret: string;
  relays: string[];
  pubkey?: ErcXHex64;
  origin?: string;
  methods?: string[];
  manifest?: string;
  expiry?: number;
  /** Selected envelope. `nip59` is default; `nip44` is direct NIP-44 v2. */
  envelope: ErcXEnvelope;
  /** Stored-wrapper seconds. `0` means ephemeral/direct. */
  retention: ErcXRetention;
}

export interface ErcXSessionConfig {
  version: typeof ERC_X_VERSION;
  role: string;
  secret: string;
  envelope: ErcXEnvelope;
  retention: ErcXRetention;
  relays: string[];
  origin?: string;
}

export interface ErcXSessionResult {
  version: typeof ERC_X_VERSION;
  role: string;
  envelope: ErcXEnvelope;
  retention: ErcXRetention;
  relays: string[];
}

export interface ErcXSessionState {
  status: 'idle' | 'connecting' | 'active' | 'reconnecting' | 'closed';
  localRole: string;
  remoteRole?: string;
  localPubkey: string;
  remotePubkey?: string;
  /** Origin claimed by the peer; context only, never authentication. */
  remoteOrigin?: string;
  relays: string[];
  chainId: number;
  envelope: ErcXEnvelope;
  retention: ErcXRetention;
}

export interface ErcXProviderEvent {
  name: 'connect' | 'disconnect' | 'chainChanged' | 'accountsChanged' | 'message';
  value: unknown;
}

export const ERC_X_CONTROL_METHODS = Object.freeze([
  'session_batch',
  'session_capabilities',
  'session_close',
  'session_connect',
  'session_event',
  'session_ping',
  'session_reconnect',
  'session_select',
  'session_payload_part',
  'session_payload_commit',
]);

export const ERC_X_OPTIONAL_CONTROL_METHODS = Object.freeze([
  'session_batch',
  'session_event',
  'session_reconnect',
  'session_payload_part',
  'session_payload_commit',
]);
