import { expect, test } from 'bun:test';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';
import { NostrConnectClient, RemoteSigner, createBunkerUri, generateSecretKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';

test('live local relay: direct pairing exposes diagnostics', async () => {
  const relay = startNostrRelay({ port: 0 });
  try {
    const signerKey = generateSecretKey();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey,
      relays: [relay.url],
    }));
    const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [relay.url] });
    const signer = new RemoteSigner({ secretKey: signerKey, channel: signerTransport, relays: [relay.url] });
    await signer.accept(pointer);

    const clientTransport = new NostrConnection({ relays: [relay.url], debug: () => {} });
    const client = new NostrConnectClient({
      secretKey: clientTransport.secretKey,
      channel: clientTransport,
    });
    await client.connect(pointer);
    await client.ping();
    const diagnostics = clientTransport.diagnostics();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      relay: new URL(relay.url).toString(),
      failures: 0,
    });
    expect(diagnostics[0]!.publishes).toBeGreaterThan(0);
    await client.logout();
    clientTransport.close();
    signerTransport.close();
    expect(relay.stats()).toMatchObject({ accepted: expect.any(Number), rejected: 0 });
    expect(relay.stats().accepted).toBeGreaterThan(0);
  } finally {
    relay.close();
  }
});
