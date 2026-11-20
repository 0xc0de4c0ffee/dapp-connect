import type { NostrConnectPeer } from '@dapp-connect/sdk/nostrconnect';

export type PeerSource = NostrConnectPeer | (() => NostrConnectPeer);

export function getPeer(source: PeerSource): NostrConnectPeer {
  return typeof source === 'function' ? source() : source;
}

export interface WalletOption {
  id?: string;
  name?: string;
  description?: string;
  iconUrl?: string;
  iconBackground?: string;
  disabled?: boolean;
}
