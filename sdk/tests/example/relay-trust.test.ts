import { expect, test } from 'bun:test';
import { createDemoConfig } from '../../../example/shared/config.ts';
import {
  createDemoRelayPolicy, relayPolicySummary, relayTrustRows,
} from '../../../example/shared/relay-trust.ts';
import { buildRuntimeConfig } from '../../../example/shared/runtime-config.ts';

test('relay trust classifies configured, public, local, and unknown relays', () => {
  const policy = createDemoRelayPolicy();
  const rows = relayTrustRows(
    policy,
    ['ws://127.0.0.1:4444/relay', 'wss://relay.damus.io', 'wss://unknown.example'],
    ['wss://relay.damus.io/'],
  );
  const byRelay = Object.fromEntries(rows.map((row) => [row.relay, row]));
  expect(byRelay['ws://127.0.0.1:4444/relay']).toMatchObject({
    state: 'local', source: 'configured', active: false,
  });
  expect(byRelay['wss://relay.damus.io']).toMatchObject({
    state: 'public', source: 'configured', active: true,
  });
  expect(byRelay['wss://unknown.example']).toMatchObject({
    state: 'unknown', source: 'configured',
  });
  expect(byRelay['wss://unknown.example']?.warning).toContain('Unknown relay');
  expect(rows.some((row) => row.relay === 'wss://relay.nostr.net' && row.source === 'allowlist'))
    .toBe(true);
  const summary = relayPolicySummary(policy, ['wss://relay.damus.io', 'wss://unknown.example']);
  expect(summary.warnings).toHaveLength(1);
  expect(summary.rejected).toEqual([]);
  expect(policy.check(['wss://relay.damus.io']).relays).toEqual(['wss://relay.damus.io/']);
});

test('runtime config keeps one canonical structure for both examples', () => {
  const config = createDemoConfig();
  const runtime = buildRuntimeConfig({
    side: 'wallet',
    config,
    relays: config.nostrRelays,
    activeRelays: [],
    localKey: '11'.repeat(32),
    peerKey: '22'.repeat(32),
    theme: 'dark',
    providerMode: 'signing-only',
    passkey: 'main',
    account: { address: '0x'.padEnd(42, '1'), balance: '2.5', nonce: '0x0' },
  });
  expect(runtime).toMatchObject({
    app: 'wallet',
    providerMode: 'signing-only',
    passkey: 'main',
    evmAddress: '0x'.padEnd(42, '1'),
    nonce: '0x0',
    theme: 'dark',
  });
  expect(Object.keys(runtime)).not.toContain('ercX');
  expect((runtime.relays as { configured: string[] }).configured).toEqual(['ws://127.0.0.1:4444/relay']);
  expect(runtime).not.toHaveProperty('ercX');
  expect(runtime.ercx).toBeNull();
});
