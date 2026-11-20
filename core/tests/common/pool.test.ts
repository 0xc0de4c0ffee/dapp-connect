import { expect, test } from 'bun:test';
import { generateSecretKey } from 'nostr-tools';
import { RelayPool, RelayScope } from '../../src/common/pool.ts';
import { ErcXTransport } from '../../src/ercx/transport.ts';

test('reference-counts relays and deduplicates holders', () => {
  const pool = new RelayPool({ enableReconnect: false });
  pool.retain(['wss://a.example/', 'wss://a.example/']);
  expect(pool.relays()).toEqual(['wss://a.example/']);
  pool.retain(['wss://b.example/']);
  pool.release(['wss://a.example/']);
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  pool.release(['wss://a.example/']);
  expect(pool.relays()).toEqual(['wss://b.example/']);
  pool.release(['wss://missing.example/']);
  expect(pool.relays()).toEqual(['wss://b.example/']);
  pool.close();
  expect(pool.relays()).toEqual([]);
});

test('ERC-X subscription leases keep overlap relays alive until unsubscribed', () => {
  const pool = new RelayPool({ enableReconnect: false });
  const transport = new ErcXTransport({
    relays: ['wss://a.example/'], pool, secretKey: generateSecretKey(),
  });
  const unsubOverlap = transport.subscribeOn(['wss://b.example/'], () => {});
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  // Updating primary relays does not close an active overlap subscription.
  transport.setRelays(['wss://a.example/']);
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  unsubOverlap();
  expect(pool.relays()).toEqual(['wss://a.example/']);
  const rotation = transport.createRotation();
  rotation.apply();
  expect(pool.relays()).toEqual(['wss://a.example/']);
  transport.close();
  expect(pool.relays()).toEqual([]);
  pool.close();
});

test('a failed auth-key rotation keeps relay ownership consistent', () => {
  const pool = new RelayPool({ enableReconnect: false, maxRelays: 1 });
  const scope = new RelayScope('old', pool);
  scope.retain(['wss://a.example/']);
  expect(() => scope.setAuthKey('new')).toThrow('limit');
  // The failed rotation must not strand references under the old identity.
  scope.close();
  expect(pool.relays()).toEqual([]);
  pool.close();
});

test('a successful auth-key rotation moves relay ownership', () => {
  const pool = new RelayPool({ enableReconnect: false });
  const scope = new RelayScope('old', pool);
  scope.retain(['wss://a.example/', 'wss://b.example/']);
  scope.setAuthKey('new');
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  scope.close();
  expect(pool.relays()).toEqual([]);
  pool.close();
});

test('old identity subscription lease survives rotation and pool cap failure', () => {
  const pool = new RelayPool({ enableReconnect: false, maxRelays: 3 });
  const scope = new RelayScope('old', pool);
  scope.retain(['wss://a.example/']);
  const originalPool = scope.pool;
  const lease = scope.lease(['wss://b.example/']);
  expect(lease.pool).toBe(originalPool);
  scope.setAuthKey('new');
  expect(scope.pool).not.toBe(originalPool);
  expect(lease.pool).toBe(originalPool);
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  expect(() => scope.lease(['wss://c.example/', 'wss://d.example/'])).toThrow('limit');
  expect(pool.relays()).toEqual(['wss://a.example/', 'wss://b.example/']);
  lease.release();
  lease.release();
  expect(pool.relays()).toEqual(['wss://a.example/']);
  scope.close();
  expect(pool.relays()).toEqual([]);
  pool.close();
});
