import type { DebugHandler } from 'dapp-connect/shared';
import type { WcKeyPair } from './crypto.ts';
import type { WcRelay } from './uri.ts';
import type { WcSessionRequestParams } from './rpc.ts';

export interface WcMetadata { name: string; description: string; url: string; icons: string[] }
export interface WcParticipant { publicKey: string; metadata: WcMetadata }
export interface WcProposalNamespace { chains?: string[]; methods: string[]; events: string[] }
export interface WcSessionNamespace extends WcProposalNamespace { accounts: string[] }
export type WcProposalNamespaces = Record<string, WcProposalNamespace>;
export type WcSessionNamespaces = Record<string, WcSessionNamespace>;
export interface WcProposalParams {
  relays: WcRelay[];
  proposer: WcParticipant;
  requiredNamespaces: WcProposalNamespaces;
  optionalNamespaces?: WcProposalNamespaces;
  pairingTopic?: string;
}
export interface WcProposalResult { relay: WcRelay; responderPublicKey: string }
export interface WcSettleParams {
  relay: WcRelay;
  controller: WcParticipant;
  namespaces: WcSessionNamespaces;
  expiry: number;
  sessionProperties?: Record<string, string>;
}
export interface WcEventParams { chainId: string; event: { name: string; data: unknown } }
export interface WcUpdateParams { namespaces: WcSessionNamespaces }
export interface WcExtendParams { expiry: number }
export interface WcReason { code: number; message: string }
export type WcDeleteParams = WcReason;
export type WcPingParams = Record<string, never>;

export interface WalletConnectSessionState {
  role: 'dapp' | 'wallet';
  status: 'idle' | 'proposed' | 'active' | 'closed';
  publicKey: string;
  peerPublicKey?: string;
  topic?: string;
  symKey?: string;
  relay?: WcRelay;
  pairingTopic?: string;
  namespaces?: WcSessionNamespaces;
  expiry?: number;
}

export interface WalletConnectSessionOptions {
  metadata: WcMetadata;
  keyPair?: WcKeyPair;
  onRequest?: (params: WcSessionRequestParams, id: number) => unknown | Promise<unknown>;
  onEvent?: (params: WcEventParams, id: number) => void | Promise<void>;
  /** Explicit diagnostics callback; disabled when omitted. */
  debug?: DebugHandler;
}
