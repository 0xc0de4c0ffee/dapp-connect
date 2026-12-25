import { expect, test } from 'bun:test';
import {
  assertCapabilityEcho,
  canonicalMethods,
  parseAcceptResult,
  parseConnectParams,
  type ConnectExpectation,
} from '../../src/session/handshake.ts';
import { DropRequest } from '../../src/errors.ts';
import { sessionProfile } from '../../src/profiles.ts';

const SECRET = '11'.repeat(32);
const RELAY = 'wss://relay.example/';
const OTHER_RELAY = 'wss://other.example/';
const EXPECTED: ConnectExpectation = {
  secret: SECRET, envelope: 'nip59', retention: 0, profile: sessionProfile('dapp'),
};

function connect(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '1', role: 'wallet', secret: SECRET, envelope: 'nip59',
    retention: 0, relays: [RELAY], methods: ['personal_sign', 'session_chunk', 'session_chunk_ready'],
    ...overrides,
  };
}

function accept(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '1', role: 'dapp', envelope: 'nip59', retention: 0,
    relays: [RELAY], methods: ['personal_sign', 'session_chunk', 'session_chunk_ready'],
    ...overrides,
  };
}

test('malformed Connect relays and a wrong secret drop without claiming', () => {
  expect(() => parseConnectParams(connect({ relays: 'not-an-array' }), EXPECTED))
    .toThrow(DropRequest);
  expect(() => parseConnectParams(connect({ relays: ['not a url'] }), EXPECTED))
    .toThrow(DropRequest);
  expect(() => parseConnectParams(connect({ secret: '22'.repeat(32) }), EXPECTED))
    .toThrow(DropRequest);
  expect(() => parseConnectParams(connect({ envelope: 'nip44' }), EXPECTED))
    .toThrow(DropRequest);
});

test('a valid Connect with disjoint relays passes validation for the caller to burn', () => {
  const parsed = parseConnectParams(connect({ relays: [OTHER_RELAY] }), EXPECTED);
  expect(parsed.role).toBe('wallet');
  expect(parsed.relays).toEqual([OTHER_RELAY]);
});

test('dapp Connect requires a canonical method list', () => {
  expect(() => parseConnectParams(connect({ methods: ['b_method', 'a_method'] }), EXPECTED))
    .toThrow(DropRequest);
  expect(() => parseConnectParams(connect({ methods: ['a', 'a'] }), EXPECTED))
    .toThrow(DropRequest);
  expect(() => parseConnectParams(connect({ methods: undefined }), EXPECTED))
    .toThrow(DropRequest);
  // canonicalMethods itself distinguishes an unsorted list from an invalid one.
  expect(() => canonicalMethods(['b', 'a'])).toThrow('methods are invalid');
});

test('unsupported profiles are rejected', () => {
  expect(() => sessionProfile('unknown')).toThrow('profile');
});

test('an expired invite drops the Connect', () => {
  const expired: ConnectExpectation = {
    ...EXPECTED, expiry: Math.floor(Date.now() / 1000),
  };
  expect(() => parseConnectParams(connect(), expired)).toThrow('invite has expired');
});

test('Accept relays outside the invitation intersection reject', () => {
  const expected = {
    profile: sessionProfile('dapp'), role: 'dapp', envelope: 'nip59' as const,
    retention: 0 as const, relays: [RELAY],
  };
  expect(() => parseAcceptResult(accept({ relays: [OTHER_RELAY] }), expected))
    .toThrow('outside the invitation intersection');
  const accepted = parseAcceptResult(accept(), expected);
  expect(accepted.relays).toEqual([RELAY]);
  expect(accepted.methods).toEqual(['personal_sign', 'session_chunk', 'session_chunk_ready']);
});

test('draft pairing rejects either missing chunk control before claiming or confirming', () => {
  const expected = {
    profile: sessionProfile('whisper'), role: 'dapp', envelope: 'nip59' as const,
    retention: 0 as const, relays: [RELAY],
  };
  for (const methods of [
    ['personal_sign'], ['personal_sign', 'session_chunk'],
    ['personal_sign', 'session_chunk_ready'],
  ]) {
    expect(() => parseConnectParams(connect({ methods }), { ...EXPECTED, profile: expected.profile }))
      .toThrow(DropRequest);
    expect(() => parseAcceptResult(accept({ methods }), expected))
      .toThrow('chunk controls are required');
  }
});

test('capability echo accepts the exact list and rejects mismatch or extras', () => {
  assertCapabilityEcho({ methods: ['personal_sign'] }, ['personal_sign']);
  expect(() => assertCapabilityEcho({ methods: ['other'] }, ['personal_sign']))
    .toThrow('confirmation failed');
  expect(() => assertCapabilityEcho({ methods: ['personal_sign'], extra: 1 }, ['personal_sign']))
    .toThrow('confirmation failed');
  expect(() => assertCapabilityEcho({}, ['personal_sign'])).toThrow();
});
