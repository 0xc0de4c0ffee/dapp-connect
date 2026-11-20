import { expect, test } from 'bun:test';
import { createBunkerUri, createNostrConnectUri, generateSecretKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

const relays = ['wss://relay.example'];

test('permissions are generic bounded capabilities', () => {
  const key = generateSecretKey();
  const uri = createNostrConnectUri({
    clientSecretKey: key,
    relays,
    permissions: ['personal_sign', 'eth_sendTransaction:eip155:1', 'sign_event:1'],
  });
  const pointer = parseConnectionPointer(uri);
  if (pointer.kind !== 'nostrconnect') throw new Error('Expected nostrconnect pointer');
  expect(pointer.permissions).toEqual([
    'eth_sendTransaction:eip155:1', 'personal_sign', 'sign_event:1',
  ]);
});

test('standard bunker and nostrconnect URIs are direct NIP-46 only', () => {
  const bunker = createBunkerUri({ remoteSignerSecretKey: generateSecretKey(), relays });
  const nostrconnect = createNostrConnectUri({ clientSecretKey: generateSecretKey(), relays });

  for (const uri of [bunker, nostrconnect]) {
    expect(new URL(uri).searchParams.get('wrap')).toBeNull();
    expect(new URL(uri).searchParams.get('compress')).toBeNull();
    expect(parseConnectionPointer(uri)).not.toHaveProperty('giftWrap');
    expect(parseConnectionPointer(uri)).not.toHaveProperty('compression');
  }
});

test('rejects duplicate singleton parameters and unsafe metadata URLs', () => {
  const key = generateSecretKey();
  const uri = createNostrConnectUri({ clientSecretKey: key, relays });
  expect(() => parseConnectionPointer('not-a-uri')).toThrow('Connection URI is invalid');
  expect(() => parseConnectionPointer(null as never)).toThrow('Connection URI is invalid');
  expect(() => parseConnectionPointer(`${uri}&secret=duplicate`)).toThrow('duplicate secret');
  expect(() => createNostrConnectUri({
    clientSecretKey: key, relays, metadata: { url: 'javascript:alert(1)' },
  })).toThrow('http(s)');
  expect(() => createNostrConnectUri({
    clientSecretKey: key, relays, permissions: {} as never,
  })).toThrow('Permissions are invalid');
  expect(() => createNostrConnectUri({
    clientSecretKey: key, relays,
    permissions: Array.from({ length: 64 }, (_, index) => `p${index}/${'x'.repeat(124)}`),
  })).toThrow('URI is too large');
});
