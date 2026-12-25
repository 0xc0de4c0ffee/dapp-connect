import { expect, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';
import { DappConnect } from '@dapp-connect/sdk/evm';
import { DappConnectWallet } from '@dapp-connect/sdk/evm';
import { createBunkerUri, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { BlockExchange, serveBlocks } from '@dapp-connect/sdk/ipld';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';
import { Msg } from '@dapp-connect/sdk/capabilities';
import { Sats } from '@dapp-connect/sdk/capabilities';
import { Sign } from '@dapp-connect/sdk/capabilities';

test('live local relay: sign, msg, sats helpers and symmetric handlers', async () => {
  const relay = startNostrRelay({ port: 0 });
  const signerKey = generateSecretKey();
  const userKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey,
    relays: [relay.url],
    secret: 'domain-live',
  }));
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [relay.url] });
  const wallet = new DappConnectWallet({ secretKey: signerKey, channel: signerTransport, relays: [relay.url] });
  const walletBlocks = new BlockExchange();
  serveBlocks(wallet, walletBlocks);
  wallet.handle('sign.event', ([raw]) => {
    const [template] = JSON.parse(raw ?? '[]') as [Parameters<typeof finalizeEvent>[0]];
    return JSON.stringify(finalizeEvent(template, userKey));
  });
  wallet.handle('msg.send', ([raw]) => {
    const [payload] = JSON.parse(raw ?? '[]') as [{ to: string }];
    return JSON.stringify({ ack: payload.to });
  });
  wallet.handle('pay.request', ([raw]) => {
    const [payload] = JSON.parse(raw ?? '[]') as [{ amountSats: number }];
    return JSON.stringify({ invoice: `lnbc${payload.amountSats}` });
  });
  wallet.handle('pay.status', ([raw]) => {
    const [id] = JSON.parse(raw ?? '[]') as [string];
    return JSON.stringify({ id, status: 'paid' });
  });
  await wallet.accept(pointer);

  const clientTransport = new NostrConnection({ relays: [relay.url], debug: () => {} });
  const dapp = new DappConnect({
    secretKey: clientTransport.secretKey,
    channel: clientTransport,
    permissions: ['sign.event', 'msg.send', 'pay.request', 'pay.status', 'custom'],
  });
  dapp.handle('custom', ([value]) => `echo:${value ?? ''}`);
  await dapp.connect(pointer);
  expect(dapp.capabilities()).toContain('custom');
  expect(wallet.capabilities()).toContain('sign.event');
  expect(dapp.state?.status).toBe('active');
  expect(wallet.state?.status).toBe('active');
  expect(wallet.methods).toContain('sign.event');
  const negotiated = await dapp.negotiate();
  expect(negotiated.remote).toContain('sign.event');
  expect(dapp.remoteCapabilities()).toContain('sign.event');
  const walletNegotiated = await wallet.negotiate();
  expect(walletNegotiated.remote).toContain('custom');
  expect(wallet.remoteCapabilities()).toContain('custom');

  const event = await new Sign(dapp).signEvent({
    kind: 1, created_at: Math.floor(Date.now() / 1_000), tags: [], content: 'domain test',
  });
  expect(event).toMatchObject({ kind: 1, pubkey: getPublicKey(userKey), content: 'domain test' });

  expect(await new Msg(dapp).send('npub1recipient', 'hello')).toEqual({ ack: 'npub1recipient' });
  expect(await new Sats(dapp).requestPayment({ amountSats: 21, memo: 'coffee' })).toEqual({ invoice: 'lnbc21' });
  expect(await new Sats(dapp).status('pay-1')).toEqual({ id: 'pay-1', status: 'paid' });

  const payload = new TextEncoder().encode('live ipld payload');
  const block = await new BlockExchange(undefined, dapp).requestBlock(walletBlocks.put(payload).text);
  expect(new TextDecoder().decode(block)).toBe('live ipld payload');

  expect(await wallet.signer.rpc!.request('custom', ['value'])).toBe('echo:value');
  const diagnostics = clientTransport.diagnostics();
  expect(diagnostics[0]).toMatchObject({ failures: 0 });
  expect(diagnostics[0]!.publishes).toBeGreaterThan(0);

  await dapp.logout();
  clientTransport.close();
  signerTransport.close();
  const stats = relay.stats();
  expect(stats.accepted).toBeGreaterThan(0);
  expect(stats.rejected).toBe(0);
  expect(stats.delivered).toBeGreaterThan(0);
  relay.close();
});
