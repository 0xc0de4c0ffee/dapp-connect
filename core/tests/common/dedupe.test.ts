import { expect, test } from 'bun:test';
import { ReceivedDedupe } from '../../src/common/dedupe.ts';

test('received dedupe expires entries after the TTL', () => {
  let now = 1_000_000;
  const dedupe = new ReceivedDedupe({ ttlMs: 900_000, now: () => now });
  expect(dedupe.mark('peer:1')).toBe(true);
  expect(dedupe.mark('peer:1')).toBe(false);
  now += 899_999;
  expect(dedupe.mark('peer:1')).toBe(false);
  now += 2;
  expect(dedupe.mark('peer:1')).toBe(true);
  expect(dedupe.size).toBe(1);
});

test('received dedupe drops new keys when full of unexpired entries', () => {
  let now = 0;
  const dedupe = new ReceivedDedupe({ ttlMs: 1_000, max: 2, now: () => now });
  expect(dedupe.mark('a')).toBe(true);
  expect(dedupe.mark('b')).toBe(true);
  expect(dedupe.mark('c')).toBe(false);
  expect(dedupe.mark('a')).toBe(false);
  now += 1_001;
  expect(dedupe.mark('c')).toBe(true);
});

test('received dedupe validates its options and keys', () => {
  expect(() => new ReceivedDedupe({ ttlMs: 0 })).toThrow('invalid');
  expect(() => new ReceivedDedupe({ max: 0 })).toThrow('invalid');
  const dedupe = new ReceivedDedupe();
  expect(() => dedupe.mark('')).toThrow('invalid');
  dedupe.mark('key');
  expect(dedupe.size).toBe(1);
  dedupe.clear();
  expect(dedupe.size).toBe(0);
});
