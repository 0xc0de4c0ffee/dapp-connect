import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  createConnectorUri,
  parseConnectorUri,
} from 'dapp-connect/ercx';

const vectors = JSON.parse(readFileSync(
  new URL('../../../tests/fixtures/ercx/conformance.json', import.meta.url),
  'utf8',
)) as {
  secret: string;
  pubkey: string;
  responderPubkey: string;
  relays: string[];
  uri: string;
};

test('shared URI vector is stable', () => {
  const uri = createConnectorUri({
    scheme: 'dapp',
    authority: 'app.eth',
    chainId: 137,
    role: 'agent',
    secret: vectors.secret,
    relays: vectors.relays,
    pubkey: vectors.pubkey,
    origin: 'https://app.example',
    methods: ['personal_sign', 'eth_call'],
    manifest: './manifest.cbor',
    expiry: 2_000_000_000,
  });
  expect(uri).toBe(vectors.uri);
  expect(parseConnectorUri(uri)).toMatchObject({
    scheme: 'dapp',
    authority: 'app.eth',
    chainId: 137,
    role: 'agent',
    secret: vectors.secret,
    relays: ['wss://backup.example/', 'wss://relay.example/'],
    origin: 'https://app.example',
    methods: ['eth_call', 'personal_sign'],
    manifest: './manifest.cbor',
    expiry: 2_000_000_000,
  });
});
