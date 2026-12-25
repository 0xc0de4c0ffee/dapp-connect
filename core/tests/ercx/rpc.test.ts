import { expect, test } from 'bun:test';
import { getPublicKey, generateSecretKey } from 'nostr-tools';
import type { Channel } from 'dapp-connect/ercx';
import { RequestTracker, RpcExchange } from '../../src/rpc.ts';
import type { SessionRequest, SessionResponse } from '../../src/wire/types.ts';

const RECIPIENT = getPublicKey(generateSecretKey());
const RELAYS = ['wss://relay.example/'];

class FakeChannel implements Channel {
  sent: { recipient: string; wire: string; relays?: string[] | undefined }[] = [];
  sendError: Error | undefined;
  async send(recipient: string, payload: string, relays?: string[]): Promise<void> {
    this.sent.push({ recipient, wire: payload, relays });
    if (this.sendError) throw this.sendError;
  }
  subscribe(): () => void { return () => {}; }
}

function exchange(channel: FakeChannel, overrides: { requestTimeoutMs?: number; paddingBytes?: number; onTraffic?: () => void } = {}) {
  let traffic = 0;
  const rpc = new RpcExchange({
    channel,
    relays: () => RELAYS,
    onTraffic: overrides.onTraffic ?? (() => { traffic++; }),
    requestTimeoutMs: overrides.requestTimeoutMs ?? 60_000,
    paddingBytes: overrides.paddingBytes ?? 0,
  });
  return { rpc, traffic: () => traffic };
}

function lastRequest(channel: FakeChannel): SessionRequest {
  return JSON.parse(channel.sent.at(-1)!.wire) as SessionRequest;
}

test('rpc response resolves once, duplicate returns true, unknown returns false', async () => {
  const channel = new FakeChannel();
  const { rpc } = exchange(channel);
  const pending = rpc.send(RECIPIENT, 'eth_chainId');
  const id = lastRequest(channel).id;

  const response: SessionResponse = { id, result: '0x1' };
  expect(rpc.receiveResponse(response as unknown as Record<string, unknown>)).toBe(true);
  await expect(pending).resolves.toEqual(response);
  // Same completed id still returns true; unknown id returns false.
  expect(rpc.receiveResponse(response as unknown as Record<string, unknown>)).toBe(true);
  expect(rpc.receiveResponse({ id: id + 1, result: '0x2' })).toBe(false);
});

test('rpc rejects unserializable params immediately without a lingering pending id', async () => {
  const channel = new FakeChannel();
  const { rpc } = exchange(channel);
  await expect(rpc.send(RECIPIENT, 'eth_chainId', { value: 1n }))
    .rejects.toThrow();
  expect(rpc.requests.size).toBe(0);
  expect(channel.sent).toHaveLength(0);

  // The next valid request still resolves; no 30s timer lingers from the failure.
  const ok = rpc.send(RECIPIENT, 'eth_chainId');
  rpc.receiveResponse({ id: lastRequest(channel).id, result: '0x1' });
  await expect(ok).resolves.toEqual({ id: lastRequest(channel).id, result: '0x1' });
});

test('rpc leaves no pending after sync throw or async rejection', async () => {
  const channel = new FakeChannel();
  const { rpc } = exchange(channel);

  const send = channel.send.bind(channel);
  channel.send = () => { throw new Error('sync send failed'); };
  await expect(rpc.send(RECIPIENT, 'eth_chainId')).rejects.toThrow('sync send failed');
  expect(rpc.requests.size).toBe(0);
  channel.send = send;

  channel.sendError = new Error('async send failed');
  await expect(rpc.send(RECIPIENT, 'eth_chainId')).rejects.toThrow('async send failed');
  expect(rpc.requests.size).toBe(0);
});

test('rpc timeout marks the id completed so a late reply returns true', async () => {
  const channel = new FakeChannel();
  const { rpc } = exchange(channel, { requestTimeoutMs: 20 });
  const pending = rpc.send(RECIPIENT, 'eth_chainId');
  pending.catch(() => {});
  const id = lastRequest(channel).id;
  await expect(pending).rejects.toThrow('request timed out: eth_chainId');
  expect(rpc.requests.size).toBe(0);

  // Late response to a completed (timed-out) id is not an error.
  expect(rpc.receiveResponse({ id, result: '0x1' })).toBe(true);
});


test('request tracker clear drops pending entries and their timers', () => {
  const tracker = new RequestTracker();
  const timer = setTimeout(() => {}, 60_000);
  tracker.add(1, { resolve: () => {}, reject: () => {}, timer });
  expect(tracker.size).toBe(1);
  tracker.clear();
  expect(tracker.size).toBe(0);
  expect(tracker.hasPending(1)).toBe(false);
});

test('completed response ids are time-bounded, not evicted after 1024 completions', () => {
  let now = 1_000_000;
  const tracker = new RequestTracker(() => now);
  tracker.markCompleted(1);
  for (let id = 2; id <= 1_100; id++) tracker.markCompleted(id);
  expect(tracker.hasCompleted(1)).toBe(true);
  expect(tracker.hasCompleted(1_100)).toBe(true);
  now += 899_999;
  expect(tracker.hasCompleted(1)).toBe(true);
  now += 2;
  expect(tracker.hasCompleted(1)).toBe(false);
  expect(tracker.markReceived('sender', 1)).toBe(true);
});
