import { expect, test } from 'bun:test';
import { ConnectionRpc, Nip46Error, RemoteSigner, createNostrConnectUri, generateSecretKey, getPublicKey, parseConnectionPointer, type Nip46ErrorCode } from '@dapp-connect/sdk/nostrconnect';
import { TestChannel } from '../support/channel.ts';

const relays = ['wss://relay.example'];

async function failure(promise: Promise<unknown>): Promise<Nip46Error> {
  try {
    await promise;
    throw new Error('Expected rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(Nip46Error);
    expect((error as Error).name).toBe('Nip46Error');
    return error as Nip46Error;
  }
}

test('exports stable typed NIP-46 errors', () => {
  const code: Nip46ErrorCode = 'invalid_input';
  const cause = new Error('cause');
  const error = new Nip46Error('bad input', code, { cause });
  expect(error).toMatchObject({ name: 'Nip46Error', message: 'bad input', code });
  expect(error.cause).toBe(cause);
});

test('classifies request timeout, remote error, and invalid input', async () => {
  const channel = new TestChannel();
  const peer = getPublicKey(generateSecretKey());
  const rpc = new ConnectionRpc(channel, peer, relays, undefined, { requestTimeoutMs: 5 });
  rpc.start();
  expect((await failure(rpc.request('ping'))).code).toBe('timeout');
  expect((await failure(rpc.request(''))).code).toBe('invalid_input');

  channel.send = async (_recipient, payload) => {
    const { id } = JSON.parse(payload) as { id: string };
    queueMicrotask(() => channel.receive(peer, JSON.stringify({ id, error: 'denied' })));
  };
  const remote = await failure(rpc.request('sign_event'));
  expect(remote.code).toBe('remote_error');
  expect(remote.message).toBe('denied');
  rpc.close();
});

test('classifies secret reuse and wraps secret-store failures', async () => {
  const clientKey = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({
    clientSecretKey: clientKey, relays, secret: 'one-time',
  }));
  const reused = new RemoteSigner({
    secretKey: generateSecretKey(), channel: new TestChannel(), relays,
    secretStore: { claim: () => false, release: () => {} },
  });
  expect((await failure(reused.accept(pointer))).code).toBe('secret_reused');

  const cause = new Error('database unavailable');
  const broken = new RemoteSigner({
    secretKey: generateSecretKey(), channel: new TestChannel(), relays,
    secretStore: { claim: () => { throw cause; }, release: () => {} },
  });
  const storeError = await failure(broken.accept(pointer));
  expect(storeError.code).toBe('store_error');
  expect(storeError.message).toBe('Connection secret store failed');
  expect(storeError.cause).toBe(cause);
});

test('classifies malformed peer JSON as an invalid response', async () => {
  const channel = new TestChannel();
  const peer = getPublicKey(generateSecretKey());
  channel.send = async (_recipient, payload) => {
    const { id } = JSON.parse(payload) as { id: string };
    queueMicrotask(() => channel.receive(peer, JSON.stringify({ id, result: '{' })));
  };
  const rpc = new ConnectionRpc(channel, peer, relays);
  rpc.start();
  expect((await failure(rpc.negotiate())).code).toBe('invalid_response');
  rpc.close();
});
