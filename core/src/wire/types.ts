/** wire types; standard NIP-46 is an optional SDK protocol. */

import { GiftWrap, NostrConnect, Seal } from 'nostr-tools/kinds';
import type { PqAcceptReply, PqConnectOffer, PqSuite } from './pq.ts';

export const CONNECT_VERSION = '1';
/** NIP-59 rumor kind, shared with standard NIP-46 requests (NIP-01 kind table). */
export const RUMOR_KIND = NostrConnect;
/** Direct NIP-44 events reuse the standard NIP-46 kind. */
export const DIRECT_KIND = NostrConnect;
export const SEAL_KIND = Seal;
/** ERC-X-specific ephemeral wrap; NIP-59 and `nostr-tools` only build `1059`. */
export const EPHEMERAL_GIFT_WRAP_KIND = 21_059;
export const STORED_GIFT_WRAP_KIND = GiftWrap;
export const MAX_URI_BYTES = 4_096;
export const MAX_METHODS = 64;
export const MAX_BATCH = 32;
export const MAX_PENDING = 256;
export const MAX_EXPIRY_SECONDS = 600;
/** Raw bytes whose base64url encoding fits the 4096-byte `padding` field. */
export const MAX_PADDING_BYTES = 3_072;
/** Maximum stored NIP-59 retention requested by an peer. */
export const MAX_RETENTION_SECONDS = 300;
export const STORED_REPLAY_LIMIT = 100;
/** NIP-59 recommends randomizing outer timestamps up to two days into the past. */
export const MAX_PAST_SECONDS = 2 * 24 * 60 * 60;
/** Direct NIP-44 events are always fresh: replayed sends must not re-execute. */
export const DIRECT_MAX_PAST_SECONDS = 600;
/** Small allowance for clock skew; future-dated wraps are otherwise rejected. */
export const MAX_FUTURE_SECONDS = 300;
/** Requests buffered while `connecting` for an already bound peer. */
export const MAX_EARLY_REQUESTS = 32;
/** Draft `session_chunk`/`session_chunk_ready` event-ID transfer bounds. */
export const MAX_CHUNK_EVENTS = 256;
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_CHUNK_TRANSFERS = 4;
export const MIN_CHUNK_TIMEOUT_MS = 1;
export const CHUNK_TRANSFER_TTL_MS = 120_000;
export const CHUNK_PREFIX = 'chunk:v1:';
export const PQ_FRAME_PREFIX = 'pq:v1:';

/** `dapp` is the EVM provider profile; `whisper` carries application RPC. */
export type SessionScheme = 'dapp' | 'whisper';
export type Envelope = 'nip59' | 'nip44';
/** Stored-wrapper lifetime in seconds. `0` selects no stored wrapper. */
export type Retention = number;
export type Hex64 = string;
export type ChainId = number | `0x${string}`;

export interface SessionRequest {
  id: number;
  method: string;
  chainId?: ChainId;
  params?: readonly unknown[] | Record<string, unknown>;
  /** Optional opaque padding. Receivers MUST ignore it. */
  padding?: string;
}

/** Ordered signed outer event IDs plus whole-byte length, digest, and deadline. */
export interface ChunkRef {
  events: Hex64[];
  totalBytes: number;
  sha256: Hex64;
  timeoutMs: number;
}

export type ChunkDirection = 'request' | 'response';

export interface ChunkReady {
  direction: ChunkDirection;
  id: number;
  sha256: Hex64;
}

export type SessionResponse =
  | { id: number; result: unknown; error?: never; chunks?: never; padding?: string }
  | { id: number; result?: never; error: SessionError; chunks?: never; padding?: string }
  | { id: number; result?: never; error?: never; chunks: ChunkRef; padding?: string };

export interface SessionError {
  code: number;
  message: string;
  data?: unknown;
}

export interface ConnectorUri {
  scheme: SessionScheme;
  authority: string;
  /** Connection default chain; `1` when the URI omits a suffix. */
  chainId: number;
  role: string;
  secret: string;
  relays: string[];
  pubkey?: Hex64;
  origin?: string;
  methods?: string[];
  manifest?: string;
  expiry?: number;
  /** Selected envelope. `nip59` is default; `nip44` is direct NIP-44 v2. */
  envelope: Envelope;
  /** Stored-wrapper seconds. `0` means ephemeral/direct. */
  retention: Retention;
  /** Optional ordered PQ KEM suites advertised by the inviter (`pq=`). */
  pq?: PqSuite[];
  /** Optional 32-byte hex PQ key commitment parsed from a 64-byte hybrid key (`k1 || pq_digest`). */
  pqDigest?: Hex64;
  /** Optional 43-char base64url 32-byte PQ key commitment (`pqk=`). */
  pqk?: string;
}

export interface SessionConfig {
  version: typeof CONNECT_VERSION;
  role: string;
  secret: string;
  envelope: Envelope;
  retention: Retention;
  relays: string[];
  origin?: string;
  /** Advertised method snapshot. */
  methods?: string[];
  /** Optional hybrid post-quantum KEM suite selection or offer from responder. */
  pq?: { suite: PqSuite } | PqConnectOffer;
}

export interface SessionResult {
  version: typeof CONNECT_VERSION;
  role: string;
  envelope: Envelope;
  retention: Retention;
  relays: string[];
  /** Advertised method snapshot. */
  methods?: string[];
  /** Optional hybrid post-quantum KEM public key (1.5-RTT URI-committed) or ciphertext reply. */
  pq?: PqConnectOffer | PqAcceptReply;
}


export const CONTROL_METHODS = Object.freeze([
  'session_batch',
  'session_capabilities',
  'session_close',
  'session_connect',
  'session_event',
  'session_ping',
  'session_reconnect',
  'session_select',
  'session_chunk',
  'session_chunk_ready',
]);

export const OPTIONAL_CONTROL_METHODS = Object.freeze([
  'session_batch',
  'session_event',
  'session_reconnect',
  'session_chunk',
  'session_chunk_ready',
]);
