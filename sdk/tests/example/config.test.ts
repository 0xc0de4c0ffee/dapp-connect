import { expect, test } from 'bun:test';
import {
  createDemoConfig, DEMO_EVM_METHODS, DEMO_PERMISSIONS,
} from '../../../example/shared/config.ts';

test('demo config defaults to bounded localhost endpoints', () => {
  const config = createDemoConfig();
  expect(config).toMatchObject({
    nostrRelayUrl: 'ws://127.0.0.1:4444/relay',
    walletConnectRelayUrl: 'ws://127.0.0.1:4445/',
    walletConnectMode: 'local',
    chainId: '0x1',
    caipChainId: 'eip155:1',
    authority: 'app.wei',
    walletAuthority: 'wallet.gwei',
    ercxEnvelope: 'nip59',
    ercxRetention: 0,
    ercxIdleTimeoutMs: 0,
  });
  expect(DEMO_PERMISSIONS).toContain('sign_event:1');
  expect(DEMO_EVM_METHODS).toContain('eth_sendTransaction');
});

test('demo config selects authenticated hosted IRN explicitly', () => {
  const config = createDemoConfig({ VITE_WC_PROJECT_ID: 'project_12345678' });
  expect(config.walletConnectMode).toBe('irn');
  expect(config.walletConnectRelayUrl).toBe('wss://relay.walletconnect.org/');
  expect(config.walletConnectProjectId).toBe('project_12345678');
  expect(() => createDemoConfig({
    VITE_WC_PROJECT_ID: 'project_12345678',
    VITE_WC_RELAY_URL: 'ws://relay.example',
  })).toThrow('wss://');
});

test('demo config rejects unsafe endpoints and malformed chain/application values', () => {
  expect(() => createDemoConfig({ VITE_NOSTR_RELAY_URL: 'https://relay.example' })).toThrow('ws://');
  expect(() => createDemoConfig({ VITE_NOSTR_RELAY_URL: 'ws://user:pass@localhost' })).toThrow('credential-free');
  expect(() => createDemoConfig({ VITE_WC_RELAY_URL: 'ws://localhost:4445?token=secret' }))
    .toThrow('credential-free');
  expect(() => createDemoConfig({ VITE_CHAIN_ID: '0x01' })).toThrow('chain ID');
  expect(() => createDemoConfig({ VITE_DEMO_CONTRACT: '0x1234' })).toThrow('contract');
  expect(() => createDemoConfig({ VITE_DEMO_AUTHORITY: 'app.eth' })).toThrow('.wei or .gwei');
  expect(() => createDemoConfig({ VITE_DEMO_AUTHORITY: 'app' })).toThrow('.wei or .gwei');
  expect(() => createDemoConfig({ VITE_DEMO_WALLET_AUTHORITY: 'App Wei' })).toThrow('.wei or .gwei');
  expect(() => createDemoConfig({ VITE_ERCX_ENVELOPE: 'nip04' })).toThrow('nip59 or nip44');
  expect(() => createDemoConfig({ VITE_ERCX_RETENTION: 'forever' })).toThrow('seconds');
  expect(() => createDemoConfig({ VITE_ERCX_RETENTION: '301' })).toThrow('0..300');
  expect(() => createDemoConfig({ VITE_ERCX_IDLE_TIMEOUT_MS: '-1' })).toThrow('milliseconds');
  expect(() => createDemoConfig({
    VITE_ERCX_ENVELOPE: 'nip44', VITE_ERCX_RETENTION: '300',
  })).toThrow('requires retention=0');
});

test('demo config validates manifest references with the core parser', () => {
  const cid = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
  expect(createDemoConfig({ VITE_DEMO_MANIFEST: cid }).manifest).toBe(cid);
  expect(createDemoConfig({ VITE_DEMO_MANIFEST: './manifest.cbor' }).manifest)
    .toBe('./manifest.cbor');
  expect(() => createDemoConfig({ VITE_DEMO_MANIFEST: 'bafyinvalid' })).toThrow('manifest');
  expect(() => createDemoConfig({ VITE_DEMO_MANIFEST: './../secret' })).toThrow('manifest');
  expect(createDemoConfig({ VITE_MANIFEST_GATEWAY: 'https://gateway.example/ipfs/' }).manifestGateway)
    .toBe('https://gateway.example/ipfs/');
  expect(createDemoConfig({ VITE_MANIFEST_GATEWAY: 'http://localhost:8080/ipfs/' }).manifestGateway)
    .toBe('http://localhost:8080/ipfs/');
  expect(() => createDemoConfig({ VITE_MANIFEST_GATEWAY: 'http://gateway.example' }))
    .toThrow('HTTPS');
  expect(() => createDemoConfig({ VITE_MANIFEST_GATEWAY: 'https://user:pass@gateway.example' }))
    .toThrow('credential-free');
});

test('demo config exposes ENSv2 naming context without resolving it', () => {
  const config = createDemoConfig({
    VITE_DEMO_AUTHORITY: 'App.WEI',
    VITE_DEMO_WALLET_AUTHORITY: 'Wallet.GWEI',
    VITE_ERCX_ENVELOPE: 'nip44',
  });
  expect(config.authority).toBe('app.wei');
  expect(config.walletAuthority).toBe('wallet.gwei');
  expect(config.ercxEnvelope).toBe('nip44');
});
