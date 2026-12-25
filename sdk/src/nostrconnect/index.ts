export { generateSecretKey, getPublicKey } from 'nostr-tools';
export type { ConnectionChannel } from 'dapp-connect/shared';
export {
  isExpiredEvent,
  parseMetadata,
  parseRequest,
  parseResponse,
  parseSecret,
  permissionList,
  relayList,
} from './protocol.ts';
export type {
  BunkerPointer,
  ClientMetadata,
  ConnectionPointer,
  ConnectionState,
  Nip46Request,
  Nip46Response,
  NostrConnectPointer,
} from './protocol.ts';
export {
  createBunkerUri,
  createNostrConnectUri,
  parseConnectionPointer,
  normalizeConnectionPointer,
} from './uri.ts';
export { ConnectionRpc, Nip46AuthError } from './rpc.ts';
export type { Nip46Handler } from './rpc.ts';
export { Nip46Error } from './errors.ts';
export type { Nip46ErrorCode } from './errors.ts';
export { NostrConnectClient } from './client.ts';
export type { NostrConnectClientOptions } from './client.ts';
export { NostrConnectPeer } from './peer.ts';
export type {
  NostrConnectPairing,
  NostrConnectPeerOptions,
} from './peer.ts';
export { RemoteSigner } from './remote-signer.ts';
export type { ConnectionSecretStore, RemoteSignerOptions } from './remote-signer.ts';

export { NostrConnection } from './transport.ts';
export type { NostrConnectionOptions, RelayDiagnostic } from './transport.ts';
