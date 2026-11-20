import { expect, test } from 'bun:test';
import { generateSecretKey } from 'nostr-tools';
import { ErcXSession, ErcXTransport } from 'dapp-connect/ercx';
import { startNostrRelay } from '../../../relay/nostr/relay.ts';

test('ERC-X sessions connect and request over a local relay', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays });
  const walletTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays });
  const dapp = new ErcXSession({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000,
  });
  const wallet = new ErcXSession({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1,
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('ERC-X direct NIP-44 sessions connect and request', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays, envelope: 'nip44' });
  const walletTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays, envelope: 'nip44' });
  const dapp = new ErcXSession({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000, envelope: 'nip44',
  });
  const wallet = new ErcXSession({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1, envelope: 'nip44',
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('ERC-X expiring NIP-59 sessions connect and request', async () => {
  const relay = startNostrRelay({ port: 0 });
  const relays = [relay.url];
  const dappTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays, retention: 300 });
  const walletTransport = new ErcXTransport({ secretKey: generateSecretKey(), relays, retention: 300 });
  const dapp = new ErcXSession({
    channel: dappTransport, publicKey: dappTransport.publicKey, role: 'dapp',
    relays, chainId: 1, connectTimeoutMs: 5_000, retention: 300,
  });
  const wallet = new ErcXSession({
    channel: walletTransport, publicKey: walletTransport.publicKey, role: 'wallet',
    relays, chainId: 1, retention: 300,
  });
  try {
    wallet.handle('eth_chainId', () => '0x1');
    const invite = await dapp.createInvite({ scheme: 'web3', authority: 'app.eth' });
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
