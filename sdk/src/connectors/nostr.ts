import {
  parseConnectionPointer, type ConnectionPointer, type NostrConnectPeer,
} from '@dapp-connect/sdk/nostrconnect';
import { isErcXConnectorUri } from 'dapp-connect/ercx';
import type { Wallet } from '../contracts.ts';
import { getPeer, type PeerSource, type WalletOption } from './base.ts';

/** Standard NIP-46 links only; ERC-X links belong to the ERC-X connectors. */
function standardPointer(uri: string): ConnectionPointer {
  if (isErcXConnectorUri(uri)) {
    throw new Error('ERC-X links require an ERC-X connector; no implicit conversion');
  }
  return parseConnectionPointer(uri);
}

/** QR entry over a core Nostr Connect client. */
export function qr(
  peer: NostrConnectPeer,
  options: WalletOption & { kind: 'nostrconnect' },
): Wallet {
  return {
    id: options.id ?? options.kind,
    name: options.name ?? 'Nostr Connect',
    description: options.description ?? 'Pair with a nostrconnect:// invite',
    iconBackground: options.iconBackground ?? '#0f172a',
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: options.kind,
    input: 'qr',
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    createConnector: () => ({
      prepare: async () => ({ kind: 'qr' as const, uri: await peer.prepare() }),
      connect: async (input?: unknown) => peer.connect(typeof input === 'string' ? input : undefined),
      disconnect: async () => { peer.close(); },
    }),
  };
}

/** Wallet entry that creates a signer-side bunker invite. */
export function invite(source: PeerSource, options: WalletOption = {}): Wallet {
  return {
    id: options.id ?? 'bunker-invite',
    name: options.name ?? 'Bunker invite',
    description: options.description ?? 'Create a bunker:// invite for the dapp',
    iconBackground: options.iconBackground ?? '#0f172a',
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: 'bunker',
    input: 'qr',
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    createConnector: () => {
      let peer: NostrConnectPeer | undefined;
      const get = () => (peer ??= getPeer(source));
      return {
        prepare: async () => ({ kind: 'qr' as const, uri: await get().prepare() }),
        connect: async (input?: unknown) => get().connect(typeof input === 'string' ? input : undefined),
        disconnect: async () => { peer?.close(); },
      };
    },
  };
}

/** One wallet paste/scan entry accepting nostrconnect:// and bunker://. */
export function auto(source: PeerSource, options: WalletOption = {}): Wallet {
  return {
    id: options.id ?? 'link',
    name: options.name ?? 'Scan or paste link',
    description: options.description ?? 'Nostr Connect or Bunker',
    iconBackground: options.iconBackground ?? '#2563eb',
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: 'nostrconnect',
    input: 'paste',
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    createConnector: () => {
      let peer: NostrConnectPeer | undefined;
      const get = () => (peer ??= getPeer(source));
      return {
        prepare: async () => ({ kind: 'paste' as const }),
        connect: async (input?: unknown) => {
          if (typeof input !== 'string' || !input) throw new Error('Connection URI is required');
          return get().connect(standardPointer(input));
        },
        disconnect: async () => { peer?.close(); },
      };
    },
  };
}

/** Paste entry for a wallet accepting a specific link family. */
export function link(
  peer: NostrConnectPeer,
  options: WalletOption & {
    kind: 'nostrconnect' | 'bunker';
    resolve?: (uri: string) => ConnectionPointer;
  },
): Wallet {
  const resolve = options.resolve ?? standardPointer;
  return {
    id: options.id ?? `${options.kind}-link`,
    name: options.name ?? (options.kind === 'bunker' ? 'Bunker' : 'Nostr Connect'),
    description: options.description ?? 'Paste a connection link',
    iconBackground: options.iconBackground ?? '#0f172a',
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: options.kind,
    input: 'paste',
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    createConnector: () => ({
      prepare: async () => ({ kind: 'paste' as const }),
      connect: async (input?: unknown) => {
        if (typeof input !== 'string' || !input) throw new Error('Connection URI is required');
        return peer.connect(resolve(input));
      },
      disconnect: async () => { peer.close(); },
    }),
  };
}
