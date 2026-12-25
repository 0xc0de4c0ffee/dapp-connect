import { expect, test } from 'bun:test';
import { PUBLIC_RELAYS, RelayPolicy } from '@dapp-connect/sdk';

test('relay policy allows curated/local relays and classifies unknown relays', () => {
  expect(PUBLIC_RELAYS).toContain('wss://relay.nostr.net');
  expect(PUBLIC_RELAYS).toContain('wss://relay.mostr.pub');
  expect(PUBLIC_RELAYS).not.toContain('wss://relay.nostr.band');
  expect(PUBLIC_RELAYS).not.toContain('wss://relay.nostr.bg');
  const policy = new RelayPolicy({ allowLocalhost: true, unknown: 'warn' });
  const verdict = policy.check([
    'wss://relay.damus.io', 'ws://127.0.0.1:4444/relay', 'ws://127.0.0.2:4444/relay',
    'wss://unknown.example',
  ]);
  expect(verdict.relays).toHaveLength(4);
  expect(verdict.warnings).toEqual(['Unknown relay: wss://unknown.example/']);
  expect(new RelayPolicy({ unknown: 'deny' }).check(['wss://unknown.example']).rejected)
    .toHaveLength(1);
});
