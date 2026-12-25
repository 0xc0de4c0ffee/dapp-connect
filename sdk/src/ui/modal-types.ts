/** Connect modal public options and default copy. */

import type { ConnectAction, Wallet, WalletGroup } from '../contracts.ts';
import type { QrOptions } from './qr.ts';
import type { SdkTheme } from './theme.ts';

export interface ModalConfigItem { label: string; value: string }
export interface ModalConfig { title?: string; items: ModalConfigItem[] }
export type ModalSize = 'compact' | 'wide';
export type ModalLayout = 'list' | 'grid';
export interface ModalFooter { text: string; href?: string }

/** Host-facing copy overrides; defaults follow below. */
export interface ModalLabels {
  title: string;
  subtitle: string;
  config: string;
  close: string;
  back: string;
  connect: string;
  copy: string;
  copied: string;
  scan: string;
  preparing: string;
  connecting: string;
  approving: string;
  waiting: string;
  connected: string;
  pastePlaceholder: string;
  pasteHint: string;
  pasteStatus: string;
  qrHint: string;
  walletHeading: string;
}

export interface ConnectModalOptions {
  groups: WalletGroup[];
  theme?: SdkTheme;
  qr?: QrOptions;
  title?: string;
  subtitle?: string;
  /** Optional app icon shown in the modal header. */
  iconUrl?: string;
  /** RainbowKit-style compact or wide modal. Default: compact. */
  size?: ModalSize;
  /** Wallet list direction. Wide modals default to grid. */
  layout?: ModalLayout;
  /** Show wallet descriptions. Default: true. */
  showDescriptions?: boolean;
  /** Optional footer link/text below the wallet list. */
  footer?: ModalFooter;
  labels?: Partial<ModalLabels>;
  /** Developer config shown behind the gear button. */
  config?: ModalConfig | (() => ModalConfig);
  showConfig?: boolean;
  /** UI-only pairing window for QR/paste flows; default 5 minutes. */
  pairingTtlMs?: number;
  /** Show a QR image file picker in paste mode; default true. */
  allowScan?: boolean;
  /** Defaults to true; closing after connection keeps the session. */
  closeOnConnected?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
  onAction?: (action: ConnectAction, wallet: Wallet) => void;
  onConnect?: (input: string | undefined, wallet: Wallet) => void;
  onConnected?: (result: unknown, wallet: Wallet) => void | Promise<void>;
  onError?: (error: unknown, wallet?: Wallet) => void;
}

export const DEFAULT_LABELS: ModalLabels = {
  title: 'Connect wallet',
  subtitle: 'Choose how to connect over Nostr.',
  config: 'Connection details',
  close: 'Close',
  back: 'Back',
  connect: 'Connect',
  copy: 'Copy link',
  copied: 'Copied',
  scan: 'Scan QR image',
  preparing: 'Preparing connection…',
  connecting: 'Connecting…',
  approving: 'Waiting for wallet approval…',
  waiting: 'Waiting for the other peer to connect…',
  connected: 'Connected',
  pastePlaceholder: 'Paste a connect=v1 invitation',
  pasteHint: 'Paste the invitation from the other peer.',
  pasteStatus: 'Ready to connect.',
  qrHint: 'Share this invitation with the other peer.',
  walletHeading: 'Continue in wallet',
};

