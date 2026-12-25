import { expect, test } from 'bun:test';
import { createConnectorUri } from 'dapp-connect/ercx';
import { createDemoConfig } from '../../../example/shared/config.ts';
import {
  ercXDemoOptions, ercXManifestInput, ercXViewFromUri, reconnectDemoSession,
  waitForInboundSelection,
} from '../../../example/shared/ercx-demo.ts';

test('example endpoints use bounded options with NIP-11 discovery', () => {
  const config = createDemoConfig();
  expect(ercXDemoOptions(config, 'dapp', 'https://app.example')).toEqual({
    relays: ['ws://127.0.0.1:4444/relay'],
    profile: 'dapp',
    chainId: 1,
    origin: 'https://app.example',
    envelope: 'nip59',
    retention: 0,
    connectTimeoutMs: 120_000,
    requestTimeoutMs: 120_000,
    idleTimeoutMs: 0,
    relayInfo: true,
  });
});

test('example view and manifest input derive only display context', () => {
  const config = createDemoConfig({ VITE_MANIFEST_GATEWAY: 'https://gateway.example/ipfs/' });
  const uri = createConnectorUri({
    scheme: 'dapp', authority: 'app.example', role: 'dapp',
    secret: '11'.repeat(32), pubkey: '22'.repeat(32),
    relays: ['wss://relay.example'], origin: 'https://app.example',
    methods: ['eth_chainId'], manifest: './manifest.cbor', envelope: 'nip59', retention: 0,
  });
  const view = ercXViewFromUri(uri, 'responder', ['session_chunk'], ['wss://other.example/']);
  expect(view).toMatchObject({
    direction: 'responder', authority: 'app.example', role: 'dapp',
    relays: ['wss://other.example/'], methods: ['session_chunk'],
    manifest: './manifest.cbor', scheme: 'dapp', envelope: 'nip59',
    retention: 0, pubkey: '22'.repeat(32),
  });
  expect(ercXManifestInput(config, view)).toMatchObject({
    manifest: './manifest.cbor',
    origin: 'https://app.example',
    gateway: 'https://gateway.example/ipfs/',
  });
  expect(ercXManifestInput(config, view)?.gateways).toContain('https://api.tacit.finance/ipfs/');
  expect(ercXManifestInput(config, undefined)).toBeUndefined();
  const { manifest: _manifest, ...withoutManifest } = view;
  expect(ercXManifestInput(createDemoConfig(), withoutManifest)).toBeUndefined();
});

test('selection wait resolves on active selection, inactivity, and timeout', async () => {
  let status = 'active';
  const endpoint = {
    state: { get status() { return status; } },
    session: { selectedInbound: [] as string[] },
  };
  const pending = waitForInboundSelection(endpoint, 150);
  setTimeout(() => { endpoint.session.selectedInbound = ['eth_call']; }, 10);
  expect(await pending).toEqual(['eth_call']);

  endpoint.session.selectedInbound = [];
  status = 'closed';
  expect(await waitForInboundSelection(endpoint, 50)).toEqual([]);

  status = 'active';
  endpoint.session.selectedInbound = [];
  const started = Date.now();
  expect(await waitForInboundSelection(endpoint, 20)).toEqual([]);
  expect(Date.now() - started).toBeGreaterThanOrEqual(15);
});

test('reconnect helper selects session_reconnect once and returns state', async () => {
  const selected: string[][] = [];
  const endpoint = {
    state: { status: 'active' },
    session: { selectedInbound: [], selectedOutbound: ['eth_call'] },
    selectedOutbound: ['eth_call'],
    async select(methods: string[]) {
      selected.push(methods);
      (endpoint as { selectedOutbound: string[] }).selectedOutbound = [...methods];
      return [...methods];
    },
    async reconnect() { return { status: 'active', relays: ['wss://relay.example/'] } as never; },
  };
  expect(await reconnectDemoSession(endpoint)).toMatchObject({
    status: 'active', relays: ['wss://relay.example/'],
  });
  expect(selected).toEqual([['eth_call', 'session_reconnect']]);
  await reconnectDemoSession(endpoint);
  expect(selected).toHaveLength(1);
});
