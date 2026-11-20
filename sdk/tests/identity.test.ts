import { expect, test } from 'bun:test';
import { isEthName, isGweiName, isWeiName, nip05Url, parseNip05 } from '@dapp-connect/sdk/identity';

test('parses and validates NIP-05 identifiers', () => {
  expect(parseNip05('bob@example.com')).toEqual({ local: 'bob', domain: 'example.com' });
  expect(parseNip05('_@Example.COM')).toEqual({ local: '_', domain: 'example.com' });
  expect(nip05Url({ local: 'bob', domain: 'example.com' }))
    .toBe('https://example.com/.well-known/nostr.json?name=bob');
  for (const value of ['bob', '@example.com', 'bob@', 'Bob@example.com', 'bob@localhost', 'bob@-x.com']) {
    expect(() => parseNip05(value)).toThrow('NIP-05 identifier is invalid');
  }
  expect(() => nip05Url({ local: 'a b', domain: 'example.com' })).toThrow('NIP-05 identifier is invalid');
});

test('validates ENS/.wei/.gwei name syntax without resolving', () => {
  expect(isEthName('vitalik.eth')).toBe(true);
  expect(isEthName('sub.vitalik.eth')).toBe(true);
  expect(isEthName('Vitalik.eth')).toBe(false);
  expect(isEthName('vitalik')).toBe(false);
  expect(isEthName('vitalik.eth.')).toBe(false);
  expect(isWeiName('alice.wei')).toBe(true);
  expect(isWeiName('a.b.wei')).toBe(false);
  expect(isGweiName('alice.gwei')).toBe(true);
  expect(isGweiName('alice.wei')).toBe(false);
});
