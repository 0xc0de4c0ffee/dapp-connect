import type { ClientMetadata } from '@dapp-connect/sdk/nostrconnect';
import type { EvmRequestArguments } from 'dapp-connect/shared';
import type { ConnectAction, Wallet, WalletInput } from '../contracts.ts';
import type { WalletOption } from './base.ts';

export interface WalletConnectConfig {
  projectId?: string;
  relayUrl?: string;
  metadata: ClientMetadata;
  chains?: string[];
}

/** Host-owned WalletConnect runtime; the SDK only renders its entry. */
export interface WalletConnectAdapter {
  prepare?(config: WalletConnectConfig): Promise<ConnectAction>;
  connect(config: WalletConnectConfig, input?: unknown): Promise<unknown>;
  disconnect(): Promise<void>;
  request?(request: EvmRequestArguments): Promise<unknown>;
}

export interface WalletConnectOption extends WalletOption {
  /** Dapps normally render a pairing QR; wallets accept a pasted/scanned `wc:` URI. */
  input?: Extract<WalletInput, 'qr' | 'paste'>;
}

/** UI entry for a dapp-supplied WalletConnect adapter. */
export function walletConnect(
  adapter: WalletConnectAdapter,
  config: WalletConnectConfig,
  options: WalletConnectOption = {},
): Wallet {
  const input = options.input ?? 'qr';
  return {
    id: options.id ?? 'walletconnect',
    name: options.name ?? 'WalletConnect',
    description: options.description ?? 'Scan with any WalletConnect-compatible wallet',
    iconBackground: options.iconBackground ?? '#3b99fc',
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: 'walletconnect',
    input,
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    createConnector: () => ({
      prepare: () => input === 'paste'
        ? Promise.resolve({ kind: 'paste' })
        : adapter.prepare?.(config) ?? Promise.resolve({ kind: 'none' }),
      connect: (value) => adapter.connect(config, value),
      disconnect: () => adapter.disconnect(),
    }),
  };
}
