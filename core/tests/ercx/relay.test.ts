import { expect, test } from 'bun:test';
import { generateSecretKey } from 'nostr-tools';
import { Session, Transport } from 'dapp-connect/ercx';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';

// Stored mode requires NIP-40 evidence, so this test injects a scoped fixture
// instead of relying on the dev relay's NIP-11 document.
const nip40RelayInfo = {
  fetch: (async () => new Response(
    JSON.stringify({ supported_nips: [1, 40, 59] }), { status: 200 },
  )) as unknown as typeof fetch,
};

test('sessions connect and request over a local relay', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new Transport({ secretKey: generateSecretKey(), relays });
  const walletTransport = new Transport({ secretKey: generateSecretKey(), relays });
  const dapp = new Session({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000,
  });
  const wallet = new Session({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1,
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const accepting = wallet.accept(invite);
    await dapp.waitForSession();
    await accepting;
    await dapp.select(['eth_chainId']);
    expect(await dapp.request('eth_chainId')).toBe('0x1');
    const oldKey = dapp.publicKey;
    await dapp.select(['eth_chainId', 'session_reconnect']);
    await dapp.reconnect();
    expect(dapp.publicKey).not.toBe(oldKey);
    expect(await dapp.request('eth_chainId')).toBe('0x1');
  } finally {
    await dapp.close();
    await wallet.close();
    dappTransport.close();
    walletTransport.close();
    relay.close();
  }
}, 15_000);

test('direct NIP-44 sessions connect and request', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new Transport({ secretKey: generateSecretKey(), relays, envelope: 'nip44' });
  const walletTransport = new Transport({ secretKey: generateSecretKey(), relays, envelope: 'nip44' });
  const dapp = new Session({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000, envelope: 'nip44',
  });
  const wallet = new Session({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1, envelope: 'nip44',
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const accepting = wallet.accept(invite);
    await dapp.waitForSession();
    await accepting;
    await dapp.select(['eth_chainId']);
    expect(await dapp.request('eth_chainId')).toBe('0x1');
  } finally {
    await dapp.close();
    await wallet.close();
    dappTransport.close();
    walletTransport.close();
    relay.close();
  }
}, 15_000);

test('expiring NIP-59 sessions connect and request', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new Transport({
    secretKey: generateSecretKey(), relays, retention: 300, relayInfo: nip40RelayInfo,
  });
  const walletTransport = new Transport({
    secretKey: generateSecretKey(), relays, retention: 300, relayInfo: nip40RelayInfo,
  });
  const dapp = new Session({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000, retention: 300,
  });
  const wallet = new Session({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1, retention: 300,
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const accepting = wallet.accept(invite);
    await dapp.waitForSession();
    await accepting;
    await dapp.select(['eth_chainId']);
    expect(await dapp.request('eth_chainId')).toBe('0x1');
  } finally {
    await dapp.close();
    await wallet.close();
    dappTransport.close();
    walletTransport.close();
    relay.close();
  }
}, 15_000);

test('hybrid PQ sessions (ML-KEM-768 and ML-KEM-1024) connect, chunk, and rotate PQ keys on reconnect over a local relay', async () => {
  for (const suite of ['ml-kem-768', 'ml-kem-1024'] as const) {
    const relay = startNostrRelay({ port: 0 });
    const relays = [relay.url];
    const dappTransport = new Transport({ secretKey: generateSecretKey(), relays });
    const walletTransport = new Transport({ secretKey: generateSecretKey(), relays });
    const dapp = new Session({
      channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
      relays, chainId: 1, connectTimeoutMs: 5_000,
    });
    const wallet = new Session({
      channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
      relays, chainId: 1,
    });
    try {
      wallet.handle('eth_chainId', () => '0x1');
      wallet.handle('eth_echo', (params) => params);
      const invite = await dapp.createInvite({
        scheme: 'dapp', authority: 'app.eth', pq: [suite],
      });
      const accepting = wallet.accept(invite);
      const dappState = await dapp.waitForSession();
      const walletState = await accepting;
      expect(dappState.pqSuite).toBe(suite);
      expect(walletState.pqSuite).toBe(suite);

      await dapp.select(['eth_chainId', 'eth_echo', 'session_reconnect']);
      await wallet.select(['eth_chainId', 'eth_echo', 'session_reconnect']);
      expect(await dapp.request('eth_chainId')).toBe('0x1');

      // PQ-sealed chunked transfer over the live local relay.
      const big = { blob: 'x'.repeat(24_000) };
      expect(await dapp.requestChunked('eth_echo', big)).toEqual(big);

      // Reconnect rotates both Schnorr transport key and ML-KEM PQ session key.
      const oldKey = dapp.publicKey;
      const rotated = await dapp.reconnect();
      expect(dapp.publicKey).not.toBe(oldKey);
      expect(rotated.pqSuite).toBe(suite);
      expect(await dapp.request('eth_chainId')).toBe('0x1');
    } finally {
      await dapp.close();
      await wallet.close();
      dappTransport.close();
      walletTransport.close();
      relay.close();
    }
  }
}, 20_000);
