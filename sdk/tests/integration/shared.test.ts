import { expect, test } from 'bun:test';
import {
  isExpiredEvent,
  parseMetadata,
  parseSecret,
  permissionList,
  relayList,
} from '@dapp-connect/sdk/nostrconnect';

test('shared parsers reject malformed values and bound relay lists', () => {
  expect(parseSecret('', false)).toBeUndefined();
  expect(() => parseSecret('', true)).toThrow('required');
  expect(() => parseSecret('bad secret', false)).toThrow('invalid');
  expect(parseMetadata('')).toBeUndefined();
  expect(parseMetadata({ name: 'App' })).toEqual({ name: 'App' });
  expect(() => parseMetadata('{')).toThrow();
  expect(() => parseMetadata({ url: 'ftp://example.com' })).toThrow('http(s)');
  expect(() => parseMetadata({ name: 'x'.repeat(2_049) })).toThrow('invalid');
  expect(permissionList('eth_call,sign.event')).toEqual(['eth_call', 'sign.event']);
  expect(permissionList(undefined)).toEqual([]);
  expect(() => permissionList('bad permission')).toThrow('invalid');
  expect(() => relayList([])).toThrow('invalid');
  expect(() => relayList(['https://relay.example'])).toThrow('ws://');
});

test('NIP-40 expiration follows the tag semantics used by nostr-tools', () => {
  expect(isExpiredEvent({ tags: [['expiration', '100']] }, 100)).toBe(true);
  expect(isExpiredEvent({ tags: [['expiration', '101']] }, 100)).toBe(false);
  expect(isExpiredEvent({ tags: [] }, 100)).toBe(false);
});
