import { assertEvmChainId, MAX_RETENTION_SECONDS } from '@dapp-connect/sdk/evm';
import { normalizeManifest } from '@dapp-connect/sdk/manifest';
import { isEthName, isGweiName, isWeiName } from '@dapp-connect/sdk/identity';
import { buildDemoManifest } from './demo-manifest.ts';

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

export const DEMO_PERMISSIONS = DEMO_EVM_METHODS;

export interface DemoConfig {
  /** First configured relay; kept for single-relay config compatibility. */
  readonly nostrRelayUrl: string;
  readonly nostrRelays: readonly string[];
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
  readonly ercxConnectTimeoutMs: number;
  readonly ercxRequestTimeoutMs: number;
  readonly ercxIdleTimeoutMs: number;
  readonly manifest?: string;
  readonly manifestGateway?: string;
  readonly manifestGateways: readonly string[];
  readonly manifestCid: string;
}

export type DemoEnvironment = Partial<Record<
  'VITE_NOSTR_RELAY_URL' | 'VITE_NOSTR_RELAYS' | 'VITE_USE_LOCAL_RELAY' |
  'VITE_CHAIN_ID' | 'VITE_DEMO_CONTRACT' |
  'VITE_DEMO_AUTHORITY' | 'VITE_DEMO_WALLET_AUTHORITY' |
  'VITE_ERCX_ENVELOPE' | 'VITE_ERCX_RETENTION' |
  'VITE_ERCX_CONNECT_TIMEOUT_MS' | 'VITE_ERCX_REQUEST_TIMEOUT_MS' |
  'VITE_ERCX_IDLE_TIMEOUT_MS' |
  'VITE_DEMO_MANIFEST' | 'VITE_MANIFEST_GATEWAY' | 'VITE_MANIFEST_GATEWAYS',
  string
>> & { PROD?: boolean };

const LOCAL_NOSTR_RELAY = 'ws://127.0.0.1:4444/relay';
/** Public relays used by production/static builds unless overridden. */
export const PUBLIC_DEMO_RELAYS = Object.freeze([
  'wss://relay.damus.io/',
  'wss://relay.nostr.net/',
  'wss://relay.primal.net/',
]);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const LOCAL_IPFS_GATEWAY = 'http://127.0.0.1:8080/ipfs/';
/** Local Kubo first, then Tacit's gateway race list from dapp/tacit.js. */
export const DEFAULT_MANIFEST_GATEWAYS = Object.freeze([
  LOCAL_IPFS_GATEWAY,
  'https://api.tacit.finance/ipfs/',
  'https://ipfs.filebase.io/ipfs/',
  'https://ipfs.orbitor.dev/ipfs/',
  'https://gateway.pinata.cloud/ipfs/',
]);
const DEFAULT_DEMO_TIMEOUT_MS = 120_000;
const MAX_DEMO_TIMEOUT_MS = 600_000;

function nameAuthority(value: string, label: string): string {
  const name = value.trim().toLowerCase();
  if (!isEthName(name) && !isWeiName(name) && !isGweiName(name)) {
    throw new Error(`${label} must be an ENS name (.eth, .wei, or .gwei)`);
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

function demoTimeout(value: string | undefined, fallback: number, label: string): number {
  const text = value?.trim();
  if (text === undefined || text === '') return fallback;
  if (!/^[0-9]+$/.test(text)) throw new Error(`${label} must be milliseconds`);
  const timeout = Number(text);
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > MAX_DEMO_TIMEOUT_MS) {
    throw new Error(`${label} must be 1000..${MAX_DEMO_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function relayList(environment: DemoEnvironment): string[] {
  const multi = environment.VITE_NOSTR_RELAYS?.trim();
  if (multi !== undefined) {
    if (!multi) throw new Error('Nostr relays must contain 1..8 URLs');
    const values = multi.split(',').map((value) => value.trim());
    if (values.some((value) => !value) || values.length > 8) {
      throw new Error('Nostr relays must contain 1..8 URLs');
    }
    const relays = values.map((value) => relayUrl(value, 'Nostr relay'));
    if (new Set(relays).size !== relays.length) throw new Error('Nostr relays must be distinct');
    return relays;
  }
  const single = environment.VITE_NOSTR_RELAY_URL?.trim();
  if (single) return [relayUrl(single, 'Nostr relay')];
  if (environment.PROD === true && environment.VITE_USE_LOCAL_RELAY !== '1') {
    return [...PUBLIC_DEMO_RELAYS];
  }
  return [LOCAL_NOSTR_RELAY];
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
  const chainId = assertEvmChainId(environment.VITE_CHAIN_ID?.trim() || '0x1');
  const chainNumber = Number(BigInt(chainId));
  if (!Number.isSafeInteger(chainNumber) || chainNumber < 1) throw new Error('chain ID is invalid');
  const contract = environment.VITE_DEMO_CONTRACT?.trim() ||
    '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
  if (!ADDRESS.test(contract)) throw new Error('contract is invalid');
  const authority = nameAuthority(environment.VITE_DEMO_AUTHORITY ?? 'app.wei', 'Authority');
  const walletAuthority = nameAuthority(
    environment.VITE_DEMO_WALLET_AUTHORITY ?? 'wallet.gwei',
    'Wallet authority',
  );
  const ercxEnvelope = environment.VITE_ERCX_ENVELOPE?.trim() || 'nip59';
  if (ercxEnvelope !== 'nip59' && ercxEnvelope !== 'nip44') {
    throw new Error('ERC-X envelope must be nip59 or nip44');
  }
  const retentionText = environment.VITE_ERCX_RETENTION?.trim() || '0';
  if (!/^(0|[1-9][0-9]*)$/.test(retentionText)) {
    throw new Error('ERC-X retention must be an integer number of seconds');
  }
  const ercxRetention = Number(retentionText);
  if (!Number.isSafeInteger(ercxRetention) || ercxRetention < 0 ||
      ercxRetention > MAX_RETENTION_SECONDS) {
    throw new Error(`ERC-X retention must be 0..${MAX_RETENTION_SECONDS} seconds`);
  }
  if (ercxEnvelope === 'nip44' && ercxRetention !== 0) {
    throw new Error('direct ERC-X envelope requires retention=0');
  }
  const ercxConnectTimeoutMs = demoTimeout(
    environment.VITE_ERCX_CONNECT_TIMEOUT_MS, DEFAULT_DEMO_TIMEOUT_MS,
    'ERC-X connect timeout',
  );
  const ercxRequestTimeoutMs = demoTimeout(
    environment.VITE_ERCX_REQUEST_TIMEOUT_MS, DEFAULT_DEMO_TIMEOUT_MS,
    'ERC-X request timeout',
  );
  const idleText = environment.VITE_ERCX_IDLE_TIMEOUT_MS?.trim() || '0';
  if (!/^(0|[1-9][0-9]*)$/.test(idleText)) {
    throw new Error('ERC-X idle timeout must be milliseconds');
  }
  const ercxIdleTimeoutMs = Number(idleText);
  if (!Number.isSafeInteger(ercxIdleTimeoutMs) || ercxIdleTimeoutMs < 0) {
    throw new Error('ERC-X idle timeout must be milliseconds');
  }
  const manifestText = environment.VITE_DEMO_MANIFEST?.trim() || undefined;
  const manifest = manifestText === undefined ? undefined : normalizeManifest(manifestText);
  const manifestGatewayText = environment.VITE_MANIFEST_GATEWAY?.trim() || undefined;
  const manifestGateway = manifestGatewayText === undefined
    ? undefined
    : manifestGatewayUrl(manifestGatewayText);
  const gatewaysText = environment.VITE_MANIFEST_GATEWAYS?.trim();
  const manifestGateways = gatewaysText
    ? gatewaysText.split(',').map((value) => value.trim()).filter(Boolean)
      .map((value) => manifestGatewayUrl(value))
    : [...DEFAULT_MANIFEST_GATEWAYS];
  if (manifestGateways.length === 0 || manifestGateways.length > 8) {
    throw new Error('Manifest gateways must contain 1..8 URLs');
  }
  const manifestBundle = buildDemoManifest({
    chainId: chainNumber,
    address: contract,
    methods: DEMO_EVM_METHODS,
  });
  const nostrRelays = relayList(environment);
  return Object.freeze({
    nostrRelayUrl: nostrRelays[0]!,
    nostrRelays: Object.freeze([...nostrRelays]),
    chainId,
    caipChainId: `eip155:${chainNumber}`,
    chainNumber,
    contract,
    authority,
    walletAuthority,
    ercxEnvelope,
    ercxRetention,
    ercxConnectTimeoutMs,
    ercxRequestTimeoutMs,
    ercxIdleTimeoutMs,
    ...(manifest === undefined ? {} : { manifest }),
    manifestGateways: Object.freeze([...manifestGateways]),
    manifestCid: manifestBundle.envelopeCid,
    ...(manifestGateway === undefined ? {} : { manifestGateway }),
  });
}

const env = import.meta.env as DemoEnvironment;
export const demoConfig = createDemoConfig(env);

export function publicDemoConfig(config: DemoConfig): Record<string, unknown> {
  return {
    nostrRelayUrl: config.nostrRelayUrl,
    nostrRelays: [...config.nostrRelays],
    chainId: config.chainId,
    caipChainId: config.caipChainId,
    contract: config.contract,
    authority: config.authority,
    walletAuthority: config.walletAuthority,
    ...(config.manifest === undefined ? {} : { manifest: config.manifest }),
    manifestCid: config.manifestCid,
    manifestGateways: [...config.manifestGateways],
    ...(config.manifestGateway === undefined
      ? {}
      : { manifestGateway: config.manifestGateway }),
    ercx: {
      envelope: config.ercxEnvelope,
      retention: config.ercxRetention,
      connectTimeoutMs: config.ercxConnectTimeoutMs,
      requestTimeoutMs: config.ercxRequestTimeoutMs,
      idleTimeoutMs: config.ercxIdleTimeoutMs,
    },
    names: {
      resolution: 'host-owned; demos do not resolve names',
    },
    capabilities: [...DEMO_PERMISSIONS],
  };
}
