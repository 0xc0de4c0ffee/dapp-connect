import type { DebugHandler } from '../common/debug.ts';
import type { Channel } from '../transport/channel.ts';
import type { ProfileName } from '../profiles.ts';
import type {
  Envelope,
  Retention,
  SessionConfig,
  SessionRequest,
  SessionResponse,
  SessionResult,
} from '../wire/types.ts';

export type { ProviderEvent } from '../methods/provider-event.ts';
export type { Handler } from '../methods/registry.ts';

export interface SessionState {
  status: 'idle' | 'connecting' | 'active' | 'reconnecting' | 'closed';
  localRole: string;
  remoteRole?: string;
  localPubkey: string;
  remotePubkey?: string;
  /** Origin claimed by the peer; context only, never authentication. */
  remoteOrigin?: string;
  relays: string[];
  chainId: number;
  envelope: Envelope;
  retention: Retention;
}

export interface SessionOptions {
  channel: Channel;
  publicKey: string;
  role: string;
  relays: string[];
  /** `dapp` enables EIP-1193; `whisper` omits provider events; omitted means `dapp`. */
  profile?: ProfileName;
  chainId?: number;
  origin?: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Session-selected envelope. Default `nip59`; `nip44` is direct. */
  envelope?: Envelope;
  /** Stored-wrapper seconds; `0` is ephemeral/direct. */
  retention?: Retention;
  /** Close after this many milliseconds without traffic; `0` disables. */
  idleTimeoutMs?: number;
  /** Optional random opaque bytes appended to each JSON envelope. */
  paddingBytes?: number;
  /**
    * Other optional controls supported locally; peers select each direction.
    * Chunk controls are transport capabilities and cannot be configured here.
   */
  optionalControls?: readonly string[];
  debug?: DebugHandler;
}

/** Canonical handshake types live with the other wire types. */
export type SessionConnectParams = SessionConfig;
export type SessionConnectResult = SessionResult;
