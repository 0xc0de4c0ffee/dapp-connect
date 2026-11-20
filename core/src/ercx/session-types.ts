import type { DebugHandler } from '../common/debug.ts';
import type { ErcXChannel } from './channel.ts';
import type {
  ErcXEnvelope,
  ErcXResponse,
  ErcXRetention,
  ErcXSessionConfig,
  ErcXSessionResult,
} from './types.ts';

export type ErcXHandler = (
  params: readonly unknown[] | Record<string, unknown> | undefined,
  context: { id: number; method: string; chainId?: number | `0x${string}` },
) => unknown | Promise<unknown>;

export interface ErcXSessionOptions {
  channel: ErcXChannel;
  publicKey: string;
  role: string;
  relays: string[];
  /** `dapp` enables EIP-1193; `web3` is pre-draft; omitted means `web3`. */
  profile?: 'web3' | 'dapp' | 'whisper';
  chainId?: number;
  origin?: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Session-selected envelope. Default `nip59`; `nip44` is direct. */
  envelope?: ErcXEnvelope;
  /** Stored-wrapper seconds; `0` is ephemeral/direct. */
  retention?: ErcXRetention;
  /** Close after this many milliseconds without traffic; `0` disables. */
  idleTimeoutMs?: number;
  /** Optional random opaque bytes appended to each JSON envelope. */
  paddingBytes?: number;
  /** Optional controls supported locally; peers must select each direction. */
  optionalControls?: readonly string[];
  debug?: DebugHandler;
}

export interface Pending {
  resolve: (value: ErcXResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Canonical handshake types live with the other wire types. */
export type SessionConnectParams = ErcXSessionConfig;
export type SessionConnectResult = ErcXSessionResult;
