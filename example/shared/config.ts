import { assertEvmChainId, ERC_X_MAX_RETENTION_SECONDS, normalizeErcXManifest } from 'dapp-connect';
import { isGweiName, isWeiName } from '@dapp-connect/sdk/identity';

export const DEMO_EVM_METHODS = Object.freeze([
  'eth_chainId',
  'eth_accounts',
  'eth_call',
  'eth_estimateGas',
  'eth_sendTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'evm_manifest',
] as const);

export const DEMO_NIP46_METHODS = Object.freeze([
  'get_public_key',
  'sign_event',
] as const);

export const DEMO_PERMISSIONS = Object.freeze([
  'get_public_key',
  'sign_event:1',
  ...DEMO_EVM_METHODS,
]);

export interface DemoConfig {
  readonly nostrRelayUrl: string;
  readonly walletConnectRelayUrl: string;
  readonly walletConnectProjectId?: string;
  readonly walletConnectMode: 'local' | 'irn';
  readonly chainId: string;
  readonly caipChainId: string;
  readonly chainNumber: number;
  readonly contract: string;
  /** Display/URI authority for the dapp; names never become authorization. */
  readonly authority: string;
  /** Display/URI authority for a wallet-created invite. */
  readonly walletAuthority: string;
  readonly ercxEnvelope: 'nip59' | 'nip44';
  readonly ercxRetention: number;
  readonly ercxIdleTimeoutMs: number;
  readonly manifest?: string;
  readonly manifestGateway?: string;
}

export type DemoEnvironment = Partial<Record<
  'VITE_NOSTR_RELAY_URL' | 'VITE_WC_RELAY_URL' | 'VITE_WC_PROJECT_ID' |
  'VITE_CHAIN_ID' | 'VITE_DEMO_CONTRACT' |
  'VITE_DEMO_AUTHORITY' | 'VITE_DEMO_WALLET_AUTHORITY' |
  'VITE_ERCX_ENVELOPE' | 'VITE_ERCX_RETENTION' | 'VITE_ERCX_IDLE_TIMEOUT_MS' |
  'VITE_DEMO_MANIFEST' | 'VITE_MANIFEST_GATEWAY',
  string
>>;

const LOCAL_NOSTR_RELAY = 'ws://127.0.0.1:4444/relay';
const LOCAL_WC_RELAY = 'ws://127.0.0.1:4445';
const IRN_RELAY = 'wss://relay.walletconnect.org';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function nameAuthority(value: string, label: string): string {
  const name = value.trim().toLowerCase();
  if (!isWeiName(name) && !isGweiName(name)) {
    throw new Error(`${label} must be a .wei or .gwei ENS name`);
  }
  return name;
}

function relayUrl(value: string, label: string): string {
  const url = new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} must be a credential-free ws:// or wss:// URL`);
  }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (!local && url.protocol !== 'wss:') throw new Error(`${label} must use wss:// remotely`);
  return url.href;
}

function manifestGatewayUrl(value: string): string {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new Error('Manifest gateway must be a credential-free HTTPS or loopback HTTP URL');
  }
  return url.href;
}

export function createDemoConfig(environment: DemoEnvironment = {}): DemoConfig {
  const projectId = environment.VITE_WC_PROJECT_ID?.trim() || undefined;
  if (projectId && !/^[A-Za-z0-9_-]{8,128}$/.test(projectId)) {
    throw new Error('WalletConnect project ID is invalid');
  }
  const walletConnectMode = projectId ? 'irn' : 'local';
  const walletConnectRelayUrl = relayUrl(
    environment.VITE_WC_RELAY_URL?.trim() || (projectId ? IRN_RELAY : LOCAL_WC_RELAY),
    'WalletConnect relay',
  );
  if (walletConnectMode === 'irn' && !walletConnectRelayUrl.startsWith('wss://')) {
    throw new Error('Hosted WalletConnect IRN requires wss://');
  }
  const chainId = assertEvmChainId(environment.VITE_CHAIN_ID?.trim() || '0x1');
  const chainNumber = Number(BigInt(chainId));
  if (!Number.isSafeInteger(chainNumber) || chainNumber < 1) throw new Error('Demo chain ID is invalid');
  const contract = environment.VITE_DEMO_CONTRACT?.trim() ||
    '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
  if (!ADDRESS.test(contract)) throw new Error('Demo contract is invalid');
  const authority = nameAuthority(environment.VITE_DEMO_AUTHORITY ?? 'app.wei', 'Demo authority');
  const walletAuthority = nameAuthority(
    environment.VITE_DEMO_WALLET_AUTHORITY ?? 'wallet.gwei',
    'Demo wallet authority',
  );
  const ercxEnvelope = environment.VITE_ERCX_ENVELOPE?.trim() || 'nip59';
  if (ercxEnvelope !== 'nip59' && ercxEnvelope !== 'nip44') {
    throw new Error('Demo ERC-X envelope must be nip59 or nip44');
  }
  const retentionText = environment.VITE_ERCX_RETENTION?.trim() || '0';
  if (!/^(0|[1-9][0-9]*)$/.test(retentionText)) {
    throw new Error('Demo ERC-X retention must be an integer number of seconds');
  }
  const ercxRetention = Number(retentionText);
  if (!Number.isSafeInteger(ercxRetention) || ercxRetention < 0 ||
      ercxRetention > ERC_X_MAX_RETENTION_SECONDS) {
    throw new Error(`Demo ERC-X retention must be 0..${ERC_X_MAX_RETENTION_SECONDS} seconds`);
  }
  if (ercxEnvelope === 'nip44' && ercxRetention !== 0) {
    throw new Error('Demo direct ERC-X envelope requires retention=0');
  }
  const idleText = environment.VITE_ERCX_IDLE_TIMEOUT_MS?.trim() || '0';
  if (!/^(0|[1-9][0-9]*)$/.test(idleText)) {
    throw new Error('Demo ERC-X idle timeout must be milliseconds');
  }
  const ercxIdleTimeoutMs = Number(idleText);
  if (!Number.isSafeInteger(ercxIdleTimeoutMs) || ercxIdleTimeoutMs < 0) {
    throw new Error('Demo ERC-X idle timeout must be milliseconds');
  }
  const manifestText = environment.VITE_DEMO_MANIFEST?.trim() || undefined;
  const manifest = manifestText === undefined ? undefined : normalizeErcXManifest(manifestText);
  const manifestGatewayText = environment.VITE_MANIFEST_GATEWAY?.trim() || undefined;
  const manifestGateway = manifestGatewayText === undefined
    ? undefined
    : manifestGatewayUrl(manifestGatewayText);
  return Object.freeze({
    nostrRelayUrl: relayUrl(environment.VITE_NOSTR_RELAY_URL?.trim() || LOCAL_NOSTR_RELAY, 'Nostr relay'),
    walletConnectRelayUrl,
    ...(projectId ? { walletConnectProjectId: projectId } : {}),
    walletConnectMode,
    chainId,
    caipChainId: `eip155:${chainNumber}`,
    chainNumber,
    contract,
    authority,
    walletAuthority,
    ercxEnvelope,
    ercxRetention,
    ercxIdleTimeoutMs,
    ...(manifest === undefined ? {} : { manifest }),
    ...(manifestGateway === undefined ? {} : { manifestGateway }),
  });
}

const env = import.meta.env as DemoEnvironment;
export const demoConfig = createDemoConfig(env);

export function publicDemoConfig(config: DemoConfig): Record<string, unknown> {
  return {
    nostrRelayUrl: config.nostrRelayUrl,
    walletConnect: {
      mode: config.walletConnectMode,
      relayUrl: config.walletConnectRelayUrl,
      projectIdConfigured: Boolean(config.walletConnectProjectId),
    },
    chainId: config.chainId,
    caipChainId: config.caipChainId,
    contract: config.contract,
    authority: config.authority,
    walletAuthority: config.walletAuthority,
    ...(config.manifest === undefined ? {} : { manifest: config.manifest }),
    ...(config.manifestGateway === undefined
      ? {}
      : { manifestGateway: config.manifestGateway }),
    ercx: {
      envelope: config.ercxEnvelope,
      retention: config.ercxRetention,
      idleTimeoutMs: config.ercxIdleTimeoutMs,
    },
    ens: {
      chainId: '0x1',
      library: 'viem',
      resolution: 'application/SDK-only; unverified context',
    },
    capabilities: [...DEMO_PERMISSIONS],
  };
}
