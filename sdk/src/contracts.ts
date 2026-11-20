/** Cross-module wallet/UI contracts. Protocol records live with their modules. */

export interface ConnectAction {
  kind: 'none' | 'qr' | 'paste' | 'redirect';
  uri?: string;
  expiresAt?: number;
}

export interface Connector {
  prepare?(): Promise<ConnectAction>;
  connect(input?: unknown): Promise<unknown>;
  disconnect(): Promise<void>;
}

export type WalletKind = 'ercx' | 'walletconnect' | 'nostrconnect' | 'bunker';
export type WalletInput = 'qr' | 'paste' | 'none';

export interface Wallet {
  id: string;
  name: string;
  description: string;
  iconUrl?: string;
  iconBackground: string;
  kind: WalletKind;
  input: WalletInput;
  disabled?: boolean;
  createConnector(): Connector;
}

export interface WalletGroup {
  groupName: string;
  wallets: Wallet[];
}
