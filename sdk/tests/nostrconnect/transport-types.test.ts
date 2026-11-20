import { expect, test } from 'bun:test';
import type { NostrConnectionOptions, RelayDiagnostic } from '@dapp-connect/sdk/nostrconnect';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';
import { generateSecretKey } from 'nostr-tools';
import { RelayPool } from 'dapp-connect/pool';

test('replacement NIP-46 entrypoint exposes transport option types', () => {
  const options: NostrConnectionOptions = {
    secretKey: generateSecretKey(),
    relays: ['wss://relay.example/'],
    pool: new RelayPool({ enableReconnect: false }),
  };
  const diagnostics: RelayDiagnostic[] = [];
  const connection = new NostrConnection(options);
  expect(connection.publicKey).toHaveLength(64);
  expect(diagnostics).toEqual([]);
  connection.close();
});
