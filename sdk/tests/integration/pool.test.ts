import { expect, test } from 'bun:test';
import { generateSecretKey } from 'nostr-tools';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';
import { RelayPool, RelayScope } from 'dapp-connect/pool';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';

test('relay references close only when the last holder releases', () => {
  const pool = new RelayPool({ enableReconnect: false });
  const relays = ['wss://relay.example/'];
  const a = new NostrConnection({ relays, pool, secretKey: generateSecretKey() });
  const b = new NostrConnection({ relays, pool, secretKey: generateSecretKey() });
  expect(pool.relays()).toEqual(relays);
  a.close();
  expect(pool.relays()).toEqual(relays);
  b.close();
  expect(pool.relays()).toEqual([]);
});

test('rejects relay additions transactionally at the pool cap', () => {
  const pool = new RelayPool({ enableReconnect: false, maxRelays: 2 });
  expect(() => pool.retain(['wss://a.example/', 'wss://b.example/', 'wss://c.example/']))
    .toThrow('limit');
  expect(pool.relays()).toEqual([]);

  const transport = new NostrConnection({
    relays: ['wss://a.example/'], pool, secretKey: generateSecretKey(),
  });
  expect(() => transport.setRelays(['wss://b.example/', 'wss://c.example/'])).toThrow('limit');
  expect(transport.relays).toEqual(['wss://a.example/']);
  expect(pool.relays()).toEqual(['wss://a.example/']);
  transport.close();
  pool.close();
});

test('one pool isolates NIP-42 auth by transport key', async () => {
  const relay = startNostrRelay({ port: 0, requireAuth: true });
  const relays = [relay.url];
  const keys = [generateSecretKey(), generateSecretKey()];
  const pool = new RelayPool({ enableReconnect: false });
  const connections = keys.map((secretKey) =>
    new NostrConnection({ relays, pool, secretKey }));
  try {
    expect(pool.poolFor('a')).not.toBe(pool.poolFor('b'));
    await connections[0]!.send(connections[1]!.publicKey, 'first');
    await connections[1]!.send(connections[0]!.publicKey, 'second');
    expect(relay.stats().accepted).toBeGreaterThanOrEqual(2);
  } finally {
    for (const connection of connections) connection.close();
    pool.close();
    relay.close();
  }
});

test('setRelays retains additions and releases removals after overlap', () => {
  const pool = new RelayPool({ enableReconnect: false });
  const transport = new NostrConnection({
    relays: ['wss://a.example/'], pool, secretKey: generateSecretKey(),
  });
  transport.setRelays(['wss://b.example/']);
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  transport.close();
  expect(pool.relays()).toEqual([]);
  pool.close();
});
