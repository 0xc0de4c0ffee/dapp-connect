import { expect, test } from 'bun:test';
import { ConnectionRpc, generateSecretKey, getPublicKey } from '@dapp-connect/sdk/nostrconnect';
import { TestChannel } from '../support/channel.ts';

test('NIP-46 ignores ERC-X payloads on the shared direct kind', async () => {
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  const peer = getPublicKey(generateSecretKey());
  const rpc = new ConnectionRpc(channel, peer, ['wss://relay.example']);
  let invoked = false;
  rpc.handle('eth_chainId', () => { invoked = true; return '0x1'; });
  rpc.start();
  // ERC-X uses a numeric id and no params array; both are invalid for NIP-46.
  channel.receive(peer, JSON.stringify({ id: 1, method: 'eth_chainId', params: [] }));
  channel.receive(peer, JSON.stringify({ id: 1, method: 'eth_chainId' }));
  await Bun.sleep(0);
  expect(invoked).toBe(false);
  expect(channel.sent).toHaveLength(0);
  rpc.close();
});

test('requests wait for readiness and do not publish after close', async () => {
  let release!: () => void;
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  channel.gate = new Promise((resolve) => { release = resolve; });
  const rpc = new ConnectionRpc(channel, getPublicKey(generateSecretKey()), ['wss://relay.example']);
  rpc.start();
  const pending = rpc.request('ping');
  await Bun.sleep(5);
  expect(channel.sent).toHaveLength(0);
  rpc.close();
  release();
  await expect(pending).rejects.toThrow('closed while waiting');
  expect(channel.sent).toHaveLength(0);
});

test('configured request timeout includes readiness', async () => {
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  channel.gate = new Promise(() => {});
  const rpc = new ConnectionRpc(channel, getPublicKey(generateSecretKey()),
    ['wss://relay.example'], undefined, { requestTimeoutMs: 10 });
  rpc.start();
  await expect(rpc.request('ping')).rejects.toThrow('NIP-46 request timed out');
  expect(channel.sent).toHaveLength(0);
  rpc.close();
});

test('per-call request timeout must be a positive safe integer', async () => {
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  const rpc = new ConnectionRpc(channel, getPublicKey(generateSecretKey()), ['wss://relay.example']);
  rpc.start();
  for (const timeout of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(rpc.request('ping', [], timeout)).rejects.toThrow('request timeout is invalid');
  }
  expect(channel.sent).toHaveLength(0);
  rpc.close();
});

test('readiness timeout never publishes after readiness later resolves', async () => {
  let release!: () => void;
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  channel.gate = new Promise<void>((resolve) => { release = resolve; });
  const rpc = new ConnectionRpc(channel, getPublicKey(generateSecretKey()), ['wss://relay.example']);
  rpc.start();
  await expect(rpc.request('ping', [], 10)).rejects.toThrow('NIP-46 request timed out');
  release();
  await Bun.sleep(0);
  expect(channel.sent).toHaveLength(0);
  rpc.close();
});

test('oversized handler results return an error response', async () => {
  const leftChannel = new TestChannel(getPublicKey(generateSecretKey()));
  const rightChannel = new TestChannel(getPublicKey(generateSecretKey()));
  leftChannel.send = async (recipient, payload) => {
    leftChannel.sent.push({ recipient, payload });
    queueMicrotask(() => rightChannel.receive(leftChannel.pubkey, payload));
  };
  rightChannel.send = async (recipient, payload) => {
    rightChannel.sent.push({ recipient, payload });
    queueMicrotask(() => leftChannel.receive(rightChannel.pubkey, payload));
  };
  const left = new ConnectionRpc(leftChannel, rightChannel.pubkey, ['wss://relay.example']);
  const right = new ConnectionRpc(rightChannel, leftChannel.pubkey, ['wss://relay.example']);
  left.start();
  right.start();
  right.handle('large', () => 'x'.repeat(70_000));
  await expect(left.request('large')).rejects.toThrow('Response too large');
  await expect(left.request('')).rejects.toThrow('method is invalid');
  await expect(left.request('ping', ['x'.repeat(20_000)])).rejects.toThrow('params are invalid');
  rightChannel.receive(leftChannel.pubkey,
    JSON.stringify({ id: 'oversized', method: 'large', params: ['x'.repeat(20_000)] }));
  await Bun.sleep(0);
  expect(rightChannel.sent.some(({ payload }) => payload.includes('oversized'))).toBe(false);
  left.close();
  right.close();
});

test('setRelays keeps the previous list and subscription when the channel rejects', () => {
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  channel.setRelays = () => { throw new Error('Relay pool limit reached'); };
  const rpc = new ConnectionRpc(channel, getPublicKey(generateSecretKey()), ['wss://old.example']);
  rpc.start();
  expect(() => rpc.setRelays(['wss://new.example'])).toThrow('limit');
  expect(rpc.relays).toEqual(['wss://old.example/']);
  expect(channel.handlers.size).toBe(1);
  rpc.close();
  expect(channel.handlers.size).toBe(0);
});

test('relay overlap deduplicates requests and close removes every subscription', async () => {
  const channel = new TestChannel(getPublicKey(generateSecretKey()));
  const peer = getPublicKey(generateSecretKey());
  const rpc = new ConnectionRpc(channel, peer, ['wss://old.example']);
  let calls = 0;
  rpc.handle('once', () => { calls++; return 'done'; });
  rpc.start();
  rpc.setRelays(['wss://new.example']);
  expect(channel.handlers.size).toBe(2);
  channel.receive(peer, JSON.stringify({ id: 'same-request', method: 'once', params: [] }));
  await Bun.sleep(0);
  expect(calls).toBe(1);
  expect(channel.sent).toHaveLength(1);
  rpc.close();
  expect(channel.handlers.size).toBe(0);
});

test('handler responses do not publish after close while waiting for readiness', async () => {
  let release!: () => void;
  const leftChannel = new TestChannel(getPublicKey(generateSecretKey()));
  const rightChannel = new TestChannel(getPublicKey(generateSecretKey()));
  rightChannel.gate = new Promise<void>((resolve) => { release = resolve; });
  leftChannel.send = async (_recipient, payload) => {
    queueMicrotask(() => rightChannel.receive(leftChannel.pubkey, payload));
  };
  const left = new ConnectionRpc(leftChannel, rightChannel.pubkey, ['wss://relay.example']);
  const right = new ConnectionRpc(rightChannel, leftChannel.pubkey, ['wss://relay.example']);
  left.start();
  right.start();
  right.handle('slow', () => 'done');
  const pending = left.request('slow', [], 10);
  await Bun.sleep(0);
  right.close();
  release();
  await expect(pending).rejects.toThrow('timed out');
  expect(rightChannel.sent).toHaveLength(0);
  left.close();
});
