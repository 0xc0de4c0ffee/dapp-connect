import { expect, test } from 'bun:test';
import { createConnectorUri } from 'dapp-connect/ercx';
import { ercxAccept, ercxDisclosure, ercxWallet } from '@dapp-connect/sdk/connectors';
import type { ErcXEndpoint } from '@dapp-connect/sdk/evm';

function uri() {
  return createConnectorUri({
    scheme: 'dapp', authority: 'app.example', role: 'dapp',
    secret: '11'.repeat(32), pubkey: '22'.repeat(32),
    relays: ['wss://relay.example'], origin: 'https://app.example',
    methods: ['eth_chainId'], manifest: './manifest.json',
    expiry: 2_000_000_000, envelope: 'nip59', retention: 0,
  });
}

test('ERC-X disclosure exposes invitation context without authority', () => {
  expect(ercxDisclosure(uri(), 'responder')).toEqual({
    scheme: 'dapp', authority: 'app.example', chainId: 1, origin: 'https://app.example',
    relays: ['wss://relay.example/'], role: 'dapp', direction: 'responder',
    methods: ['eth_chainId'], manifest: './manifest.json', envelope: 'nip59',
    retention: 0, expiry: 2_000_000_000, pubkey: '22'.repeat(32),
  });
  expect(() => ercxDisclosure('web3://app.example/?connect=v1', 'responder')).toThrow('invalid');
});

test('paste ERC-X entries validate input and close their endpoint', async () => {
  const accepted: string[] = [];
  let closes = 0;
  const endpoint = {
    accept: async (value: string) => { accepted.push(value); return true; },
    close: async () => { closes++; },
  } as unknown as ErcXEndpoint;
  for (const entry of [ercxAccept, ercxWallet]) {
    const wallet = entry(endpoint, {
      id: 'custom', name: 'Custom', description: 'Custom entry',
      iconBackground: '#000', disabled: true, iconUrl: 'icon.png',
    });
    expect(wallet).toMatchObject({
      id: 'custom', name: 'Custom', description: 'Custom entry', disabled: true, iconUrl: 'icon.png',
    });
    const connector = wallet.createConnector();
    expect(await connector.prepare?.()).toEqual({ kind: 'paste' });
    await expect(connector.connect()).rejects.toThrow('required');
    await expect(connector.connect(42)).rejects.toThrow('required');
    expect(await connector.connect(uri())).toBe(true);
    await connector.disconnect();
  }
  expect(accepted).toEqual([uri(), uri()]);
  expect(closes).toBe(2);
});
