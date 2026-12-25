import { expect, test } from 'bun:test';
import { ConnectionRpc, createNostrConnectUri, generateSecretKey, getPublicKey, NostrConnectClient, parseConnectionPointer, RemoteSigner } from '@dapp-connect/sdk/nostrconnect';
import { TestChannel } from '../support/channel.ts';

const relays = ['wss://relay.example'];

test('reverse pairing timeout prevents late client and signer activation or send', async () => {
  let releaseClient!: () => void;
  const clientChannel = new TestChannel();
  clientChannel.gate = new Promise((resolve) => { releaseClient = resolve; });
  const clientKey = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: clientKey, relays }));
  const client = new NostrConnectClient({
    secretKey: clientKey, channel: clientChannel, pairingTimeoutMs: 10,
  });
  const connecting = client.connect(pointer);
  clientChannel.receive(getPublicKey(generateSecretKey()), JSON.stringify({ id: 'pair', result: pointer.secret }));
  await expect(connecting).rejects.toThrow('NIP-46 connect timed out');
  releaseClient();
  await Bun.sleep(0);
  expect(client.rpc).toBeUndefined();
  expect(client.state).toBeUndefined();
  expect(clientChannel.handlers.size).toBe(0);

  let releaseSigner!: () => void;
  const signerChannel = new TestChannel();
  signerChannel.gate = new Promise((resolve) => { releaseSigner = resolve; });
  const signer = new RemoteSigner({
    secretKey: generateSecretKey(), channel: signerChannel, relays, pairingTimeoutMs: 10,
  });
  await expect(signer.accept(pointer)).rejects.toThrow('NIP-46 connect timed out');
  releaseSigner();
  await Bun.sleep(0);
  expect(signerChannel.sent).toHaveLength(0);
  expect(signer.rpc).toBeUndefined();
  expect(signer.state).toBeUndefined();
});

test('auth_url gets a bounded timeout and ignores a late final response', async () => {
  const channel = new TestChannel();
  const peer = getPublicKey(generateSecretKey());
  const rpc = new ConnectionRpc(channel, peer, relays, undefined, {
    requestTimeoutMs: 100, authTimeoutMs: 10,
  });
  rpc.start();
  const pending = rpc.request('sign_event');
  await Bun.sleep(0);
  const id = (JSON.parse(channel.sent[0]!.payload) as { id: string }).id;
  channel.receive(peer, JSON.stringify({ id, result: 'auth_url', error: 'https://auth.example' }));
  await expect(pending).rejects.toThrow('NIP-46 authorization timed out');
  channel.receive(peer, JSON.stringify({ id, result: 'late signature' }));
  await Bun.sleep(0);
  rpc.close();
});

test('pairing timeout must be a positive safe integer', async () => {
  const channel = new TestChannel();
  const key = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: key, relays }));
  const client = new NostrConnectClient({ secretKey: key, channel, pairingTimeoutMs: 0 });
  await expect(client.connect(pointer)).rejects.toThrow('NIP-46 pairing timeout is invalid');
});

test('rejects a non-HTTP auth_url callback value', async () => {
  const channel = new TestChannel();
  const peer = getPublicKey(generateSecretKey());
  const rpc = new ConnectionRpc(channel, peer, relays, () => {
    throw new Error('callback must not run');
  });
  rpc.start();
  const pending = rpc.request('sign_event');
  await Bun.sleep(0);
  const id = (JSON.parse(channel.sent[0]!.payload) as { id: string }).id;
  channel.receive(peer, JSON.stringify({ id, result: 'auth_url', error: 'javascript:alert(1)' }));
  await expect(pending).rejects.toThrow('authorization URL is invalid');
  rpc.close();
});
