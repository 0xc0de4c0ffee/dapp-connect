import { expect, test } from 'bun:test';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import { encodeBase64Url, ErcXSession, parseErcXConnectorUri } from 'dapp-connect/ercx';
import { ErcXRequestTracker } from '../../src/ercx/session-requests.ts';
import { ErcXPayloads, payloadPartsRoot } from '../../src/ercx/session-payload.ts';
import { ErcXMethodRegistry, providerEvent } from '../../src/ercx/session-methods.ts';

class Channel implements ConnectionChannel {
  publicKey: string;
  relays: string[];
  peer: Channel | undefined;
  handler: ((sender: string, payload: string) => void) | undefined;
  sent: Array<{ recipient: string; payload: string; relays?: string[] }> = [];
  failNext = false;
  deliver = true;
  constructor(secretKey: Uint8Array, relays: string[]) {
    this.publicKey = getPublicKey(secretKey);
    this.relays = relays;
  }
  async send(recipient: string, payload: string, relays?: string[]): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('send failed');
    }
    this.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
    const peer = this.peer;
    if (!peer) throw new Error('peer missing');
    if (this.deliver && recipient === peer.publicKey) {
      queueMicrotask(() => peer.handler?.(this.publicKey, payload));
    }
  }
  subscribe(handler: (sender: string, payload: string) => void): () => void {
    this.handler = handler;
    return () => { if (this.handler === handler) this.handler = undefined; };
  }
  subscribeOn(
    relays: string[],
    handler: (sender: string, payload: string) => void,
  ): () => void {
    this.relays = relays;
    return this.subscribe(handler);
  }
  setRelays(relays: string[]): void { this.relays = relays; }
  createRotation(): { publicKey: string; apply(): void } {
    const secret = generateSecretKey();
    const publicKey = getPublicKey(secret);
    return {
      publicKey,
      apply: () => { this.publicKey = publicKey; },
    };
  }
}

function pair(relayA = 'wss://a.example', relayB = 'wss://b.example') {
  const a = new Channel(generateSecretKey(), [relayA]);
  const b = new Channel(generateSecretKey(), [relayA, relayB]);
  a.peer = b;
  b.peer = a;
  return { a, b };
}

function endpoints(
  channels: { a: Channel; b: Channel },
  options: { profile?: 'web3' | 'whisper'; requestTimeoutMs?: number } = {},
) {
  const { a, b } = channels;
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: options.profile ?? 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: options.profile ?? 'web3',
    ...(options.requestTimeoutMs === undefined
      ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
  });
  return { initiator, responder };
}

async function connected(options: { profile?: 'web3' | 'whisper' } = {}) {
  const channels = pair();
  const { initiator, responder } = endpoints(channels, options);
  const invite = await initiator.createInvite({
    scheme: options.profile ?? 'web3', authority: 'app.eth',
  });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  return { ...channels, initiator, responder };
}

function connectRequest(
  id: number,
  params: Record<string, unknown>,
): string {
  return JSON.stringify({ id, method: 'session_connect', params });
}

test('ERC-X claims the invite secret atomically and drops later connects', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b }, { requestTimeoutMs: 100 });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const { secret } = parseErcXConnectorUri(invite);
  const attacker = getPublicKey(generateSecretKey());
  const other = getPublicKey(generateSecretKey());
  const params = (role: string) => ({
    version: '1', role, secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'],
  });
  const accepting = responder.accept(invite);
  // Two senders race with the same valid secret before the real peer arrives.
  a.handler?.(attacker, connectRequest(50, params('intruder')));
  a.handler?.(other, connectRequest(51, params('second')));
  await Bun.sleep(10);
  // Only the first binds; the second is dropped without a reply.
  expect(initiator.state.remotePubkey).toBe(attacker);
  expect(initiator.state.remoteRole).toBe('intruder');
  expect(a.sent).toHaveLength(1);
  expect(a.sent[0]!.recipient).toBe(attacker);
  // The legitimate peer is dropped too and its connect times out.
  await expect(accepting).rejects.toThrow('timed out');
  await responder.close();
  // The bound peer is the attacker; the close handshake goes unanswered.
  void initiator.close();
});

test('ERC-X initiator drops connects after the invite expires', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({
    scheme: 'web3', authority: 'app.eth', expiry: Math.floor(Date.now() / 1000),
  });
  const { secret } = parseErcXConnectorUri(invite);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'],
  }));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  await initiator.close();
});

test('ERC-X drops wrong-secret and malformed connects without a reply', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const { secret } = parseErcXConnectorUri(invite);
  a.handler?.(b.publicKey, connectRequest(11, {
    version: '1', role: 'wallet', secret: 'f'.repeat(64), envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'],
  }));
  a.handler?.(b.publicKey, connectRequest(12, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], extra: true,
  }));
  a.handler?.(b.publicKey, connectRequest(13, {
    version: '1', role: 'wallet', secret, envelope: 'nip44', retention: 0,
    relays: ['wss://a.example'],
  }));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('ERC-X burns the invite when the relay intersection is empty', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const { secret } = parseErcXConnectorUri(invite);
  const waiting = initiator.waitForSession(1_000);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://other.example'],
  }));
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  expect(a.sent).toHaveLength(0);
  await initiator.close();
});

test('ERC-X responder buffers early requests from the bound peer', async () => {
  const { a, b } = pair();
  a.deliver = false;
  const { initiator, responder } = endpoints({ a, b });
  responder.handle('eth_chainId', () => '0x1');
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  // The initiator is active while the responder still awaits the connect result.
  expect(responder.state.status).toBe('connecting');
  const selecting = initiator.select(['eth_chainId']);
  await Bun.sleep(5);
  // Deliver the connect result, then the early select: the select is buffered
  // until the responder activates and is then answered through the normal path.
  for (const item of a.sent) b.handler?.(a.publicKey, item.payload);
  await accepting;
  expect(await selecting).toEqual(['eth_chainId']);
  expect(responder.selectedInbound).toEqual(['eth_chainId']);
  a.deliver = true;
  await initiator.close();
  await responder.close();
});

test('ERC-X drops early requests beyond the 32-entry buffer', async () => {
  const { a, b } = pair();
  a.deliver = false;
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  expect(responder.state.status).toBe('connecting');
  b.handler?.(a.publicKey, a.sent[0]!.payload);
  for (let id = 11; id <= 44; id++) {
    b.handler?.(a.publicKey, JSON.stringify({ id, method: 'session_ping', params: {} }));
  }
  await accepting;
  await Bun.sleep(10);
  const replies = b.sent.filter((item) => {
    const payload = JSON.parse(item.payload) as { id?: unknown; method?: unknown };
    return typeof payload.id === 'number' && payload.method === undefined;
  });
  expect(replies).toHaveLength(32);
  // Unknown response ids are a protocol error for the initiator; the
  // responder-side assertions above are what this test covers.
  void responder.close();
});

test('ERC-X replies to session_connect on the relay intersection only', async () => {
  const a = new Channel(generateSecretKey(), ['wss://a.example', 'wss://b.example']);
  const b = new Channel(generateSecretKey(), ['wss://a.example']);
  a.peer = b;
  b.peer = a;
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(a.sent).toHaveLength(1);
  expect(a.sent[0]!.relays).toEqual(['wss://a.example/']);
  await initiator.close();
  await responder.close();
});

test('ERC-X exposes the peer-claimed origin on both session states', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  expect(initiator.state.remoteOrigin).toBeUndefined();
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.example' });
  const accepting = responder.accept(invite, { origin: 'https://wallet.example' });
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.remoteOrigin).toBe('https://wallet.example');
  expect(responder.state.remoteOrigin).toBe('https://app.example');
  await initiator.close();
  await responder.close();
});

test('ERC-X response publish failure does not close the session', async () => {
  const { b, initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  await initiator.select(['eth_chainId']);
  b.failNext = true;
  await expect(initiator.request('eth_chainId', undefined, { timeoutMs: 100 }))
    .rejects.toThrow('timed out');
  expect(responder.state.status).toBe('active');
  expect(await initiator.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('ERC-X connect reply publish failure resets the initiator to idle', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b }, { requestTimeoutMs: 100 });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const waiting = initiator.waitForSession(1_000);
  a.failNext = true;
  const accepting = responder.accept(invite);
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  await expect(accepting).rejects.toThrow('timed out');
  await responder.close();
  await initiator.close();
});

test('ERC-X still closes locally when a session_close reply fails to publish', async () => {
  const { a, b, initiator, responder } = await connected();
  a.failNext = true;
  a.handler?.(b.publicKey, JSON.stringify({ id: 7, method: 'session_close', params: {} }));
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('ERC-X session_event on whisper returns 4200 without closing', async () => {
  const { a, b, initiator, responder } = await connected({ profile: 'whisper' });
  a.handler?.(b.publicKey, JSON.stringify({
    id: 7, method: 'session_event', params: { name: 'chainChanged', value: '0x1' },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  const reply = JSON.parse(a.sent.at(-1)!.payload) as {
    id: number; error?: { code: number };
  };
  expect(reply).toMatchObject({ id: 7, error: { code: 4200 } });
  void initiator.close();
  void responder.close();
});

test('ERC-X malformed session_event on web3 still closes the session', async () => {
  const { a, b, initiator, responder } = await connected();
  await responder.select(['session_event']);
  a.handler?.(b.publicKey, JSON.stringify({
    id: 8, method: 'session_event', params: { name: 'bogus', value: 1 },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('ERC-X rejects unknown members in session_connect params', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const { secret } = parseErcXConnectorUri(invite);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], topic: 'extra',
  }));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  await initiator.close();
});

test('ERC-X rejects unknown members in the session_connect result', async () => {
  const { a, b } = pair();
  b.deliver = false;
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await Bun.sleep(10);
  const request = JSON.parse(b.sent[0]!.payload) as { id: number };
  b.handler?.(a.publicKey, JSON.stringify({
    id: request.id,
    result: {
      version: '1', role: 'dapp', envelope: 'nip59', retention: 0,
      relays: ['wss://a.example/'], extra: true,
    },
  }));
  await expect(accepting).rejects.toThrow('connect result is invalid');
  expect(responder.state.status).toBe('idle');
  await initiator.close();
  await responder.close();
});

test('ERC-X closes on unknown members in control params', async () => {
  const cases = [
    { id: 7, method: 'session_ping', params: { extra: 1 } },
    { id: 8, method: 'session_close', params: { extra: 1 } },
    { id: 9, method: 'session_capabilities', params: { extra: 1 } },
    { id: 10, method: 'session_select', params: { methods: [], extra: 1 } },
    { id: 11, method: 'session_reconnect', params: { pubkey: 'a'.repeat(64), extra: 1 } },
  ];
  for (const request of cases) {
    const { a, b, initiator, responder } = await connected();
    await responder.select([
      'session_batch', 'session_event', 'session_reconnect',
      'session_payload_part', 'session_payload_commit',
    ]);
    a.handler?.(b.publicKey, JSON.stringify(request));
    await Bun.sleep(5);
    expect(initiator.state.status).toBe('closed');
    void responder.close();
  }
});

test('ERC-X batch excludes permission and subscription methods', async () => {
  const { initiator, responder } = await connected();
  await initiator.select(['session_batch']);
  for (const method of [
    'wallet_requestPermissions', 'wallet_revokePermissions',
    'wallet_requestExecutionPermissions', 'wallet_revokeExecutionPermission',
    'wallet_grantPermissions', 'eth_subscribe', 'eth_unsubscribe',
  ]) {
    await expect(initiator.batch([{ id: 1, method }])).rejects.toThrow('batch item');
  }
  await initiator.close();
  await responder.close();
});

test('received-request dedupe is time bounded and drops when full', () => {
  let now = 1_000_000;
  const tracker = new ErcXRequestTracker(() => now);
  expect(tracker.markReceived('sender', 1)).toBe(true);
  expect(tracker.markReceived('sender', 1)).toBe(false);
  expect(tracker.markReceived('sender', 2)).toBe(true);
  // Entries are retained for at least 900 seconds.
  now += 899_999;
  expect(tracker.markReceived('sender', 1)).toBe(false);
  now += 2;
  expect(tracker.markReceived('sender', 1)).toBe(true);
  // A full table of unexpired entries drops new requests.
  for (let id = 1; id < 4_096; id++) tracker.markReceived('flood', id);
  expect(tracker.markReceived('other', 1)).toBe(false);
  expect(tracker.markReceived('flood', 1)).toBe(false);
  // After expiry the table accepts again.
  now += 900_001;
  expect(tracker.markReceived('other', 1)).toBe(true);
});

test('ERC-X session_connect skips dedupe before activation', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const { secret } = parseErcXConnectorUri(invite);
  // A wrong-secret connect with id 1 from the responder's own key must not
  // record (sender, 1), so the real accept (also id 1) still activates.
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret: 'f'.repeat(64), envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'],
  }));
  await Bun.sleep(5);
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('ERC-X dedupes a replayed session_connect after activation', async () => {
  const { a, b, initiator, responder } = await connected();
  const connect = b.sent[0]!;
  expect(JSON.parse(connect.payload).method).toBe('session_connect');
  // A stored copy replayed after EOSE must not reach the one-shot connect path.
  a.handler?.(b.publicKey, connect.payload);
  await Bun.sleep(5);
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('ERC-X payload completed transfers free budget and reuse the cached response', async () => {
  const payloads = new ErcXPayloads();
  const chunk = new Uint8Array(18_000).fill(7);
  const data = encodeBase64Url(chunk);
  const hash = bytesToHex(sha256(chunk));
  const stage = (transfer: string, count: number, index: number) =>
    payloads.part({ transfer, index, count, sha256: hash, data });
  const manifest = (transfer: string, count: number) => {
    const parts = Array.from({ length: count }, () => chunk);
    const bytes = new Uint8Array(count * chunk.length).fill(7);
    return {
      transfer, count, totalBytes: bytes.length,
      sha256: bytesToHex(sha256(bytes)), partsRoot: payloadPartsRoot(parts),
    };
  };
  let delivered = 0;
  const commit = (value: ReturnType<typeof manifest>) =>
    payloads.commit(value, async () => { delivered++; return 'ok'; });

  const first = 'a'.repeat(64);
  const firstCount = 175; // 3,150,000 bytes
  for (let index = 0; index < firstCount; index++) stage(first, firstCount, index);
  const firstManifest = manifest(first, firstCount);
  expect(await commit(firstManifest)).toEqual({ result: 'ok' });
  expect(delivered).toBe(1);
  // A duplicate part is idempotent even though part bytes were released.
  expect(stage(first, firstCount, 0)).toEqual({ accepted: true });
  // A duplicate commit returns the cached response and never re-delivers.
  expect(await commit(firstManifest)).toEqual({ result: 'ok' });
  expect(delivered).toBe(1);

  // Completed bytes are released: a second transfer that would push the total
  // beyond the 4 MiB budget still fits.
  const second = 'b'.repeat(64);
  const secondCount = 125; // 2,250,000 bytes
  for (let index = 0; index < secondCount; index++) stage(second, secondCount, index);
});

test('ERC-X missing parts can arrive late without dispatching twice', async () => {
  let now = 1_000_000;
  const payloads = new ErcXPayloads(() => now);
  const first = new TextEncoder().encode('{"method":');
  const second = new TextEncoder().encode('"eth_call"}');
  const bytes = new Uint8Array([...first, ...second]);
  const transfer = 'c'.repeat(64);
  const manifest = {
    transfer, count: 2, totalBytes: bytes.length,
    sha256: bytesToHex(sha256(bytes)),
    partsRoot: payloadPartsRoot([first, second]),
  };
  const stage = (index: number, part: Uint8Array) => payloads.part({
    transfer, count: 2, index,
    sha256: bytesToHex(sha256(part)), data: encodeBase64Url(part),
  });
  let executions = 0;
  const commit = () => payloads.commit(manifest, async (text) => {
    executions++;
    return text;
  });
  stage(0, first);
  expect(await commit()).toEqual({ missing: [1] });
  expect(executions).toBe(0);
  now += 1_000;
  stage(1, second);
  expect(await commit()).toEqual({ result: new TextDecoder().decode(bytes) });
  expect(await commit()).toEqual({ result: new TextDecoder().decode(bytes) });
  expect(executions).toBe(1);
  now += 120_001;
  expect(() => stage(1, second)).toThrow('already consumed');
  expect(executions).toBe(1);
});

test('ERC-X completed transfer cannot re-execute after response-cache eviction', async () => {
  let now = 1_000_000;
  const payloads = new ErcXPayloads(() => now);
  const bytes = new TextEncoder().encode('{"method":"eth_call","params":[]}');
  const hash = bytesToHex(sha256(bytes));
  const data = encodeBase64Url(bytes);
  let delivered = 0;
  const stage = (transfer: string) => payloads.part({
    transfer, index: 0, count: 1, sha256: hash, data,
  });
  const commit = (transfer: string) => payloads.commit({
    transfer, count: 1, totalBytes: bytes.length,
    sha256: hash, partsRoot: payloadPartsRoot([bytes]),
  }, async () => ++delivered);
  const first = 'a'.repeat(64);
  stage(first);
  expect(await commit(first)).toEqual({ result: 1 });
  // Completing a 65th transfer evicts the first cached reply but not its
  // consumed marker. Fresh outer request IDs must not revive that operation.
  for (let id = 1; id <= 64; id++) {
    const transfer = id.toString(16).padStart(64, '0');
    stage(transfer);
    await commit(transfer);
  }
  expect(delivered).toBe(65);
  expect(() => stage(first)).toThrow('already consumed');
  expect(delivered).toBe(65);
  now += 900_001;
  // The marker is time-bounded; signed event freshness and request dedupe
  // independently reject a captured wire replay after this interval.
  expect(stage(first)).toEqual({ accepted: true });
});

test('ERC-X payload replay-table exhaustion fails closed before handler execution', async () => {
  const payloads = new ErcXPayloads(() => 1_000_000);
  const bytes = new TextEncoder().encode('{"method":"eth_call"}');
  const sha256Hex = bytesToHex(sha256(bytes));
  let executions = 0;
  const run = (id: number) => {
    const transfer = id.toString(16).padStart(64, '0');
    payloads.part({ transfer, index: 0, count: 1, sha256: sha256Hex,
      data: encodeBase64Url(bytes) });
    return payloads.commit({ transfer, count: 1, totalBytes: bytes.length,
      sha256: sha256Hex, partsRoot: payloadPartsRoot([bytes]) }, async () => ++executions);
  };
  for (let id = 0; id < 4_096; id++) await run(id);
  expect(executions).toBe(4_096);
  await expect(run(4_096)).rejects.toThrow('replay table is full');
  expect(executions).toBe(4_096);
});

test('ERC-X reconnect discards staged payload parts', async () => {
  const { a, b, initiator, responder } = await connected();
  responder.handle('eth_call', () => '0x1');
  await initiator.select([
    'eth_call', 'session_reconnect', 'session_payload_part', 'session_payload_commit',
  ]);
  const request = new TextEncoder().encode(JSON.stringify({ method: 'eth_call', params: [] }));
  const transfer = 'a'.repeat(64);
  const part = {
    transfer, index: 0, count: 1,
    sha256: bytesToHex(sha256(request)),
    data: encodeBase64Url(request),
  };
  // These injected requests are not tracked by the initiator; swallow their
  // replies so the initiator does not treat them as unsolicited responses.
  const send = b.send.bind(b);
  b.send = async (recipient, payload, relays) => {
    const id = (JSON.parse(payload) as { id?: number }).id;
    if (id === 60 || id === 61) {
      b.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
      return;
    }
    await send(recipient, payload, relays);
  };
  b.handler?.(a.publicKey, JSON.stringify({
    id: 60, method: 'session_payload_part', params: part,
  }));
  await Bun.sleep(5);
  await initiator.reconnect();
  b.handler?.(a.publicKey, JSON.stringify({
    id: 61,
    method: 'session_payload_commit',
    params: {
      transfer, count: 1, totalBytes: request.length,
      sha256: bytesToHex(sha256(request)), partsRoot: payloadPartsRoot([request]),
    },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(b.sent.at(-1)!.payload) as { id: number; error?: { message: string } };
  expect(reply.id).toBe(61);
  expect(reply.error?.message).toContain('parts are missing');
  await initiator.close();
  await responder.close();
});

test('ERC-X outgoing key rotation discards locally staged payload parts', async () => {
  const { a, b, initiator, responder } = await connected();
  initiator.handle('eth_call', () => '0x1');
  await responder.select(['eth_call', 'session_payload_part', 'session_payload_commit']);
  await initiator.select(['session_reconnect']);
  const request = new TextEncoder().encode(JSON.stringify({ method: 'eth_call', params: [] }));
  const transfer = 'b'.repeat(64);
  const hash = bytesToHex(sha256(request));
  const send = a.send.bind(a);
  a.send = async (recipient, payload, relays) => {
    const id = (JSON.parse(payload) as { id?: number }).id;
    if (id === 60 || id === 61) {
      a.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
      return;
    }
    await send(recipient, payload, relays);
  };
  a.handler?.(b.publicKey, JSON.stringify({
    id: 60, method: 'session_payload_part',
    params: { transfer, index: 0, count: 1, sha256: hash, data: encodeBase64Url(request) },
  }));
  await Bun.sleep(5);
  expect(JSON.parse(a.sent.at(-1)!.payload)).toMatchObject({ id: 60, result: { accepted: true } });
  await initiator.reconnect();
  a.handler?.(b.publicKey, JSON.stringify({
    id: 61, method: 'session_payload_commit',
    params: {
      transfer, count: 1, totalBytes: request.length,
      sha256: hash, partsRoot: payloadPartsRoot([request]),
    },
  }));
  await Bun.sleep(5);
  expect(JSON.parse(a.sent.at(-1)!.payload)).toMatchObject({
    id: 61, error: { message: 'ERC-X payload parts are missing' },
  });
  await initiator.close();
  await responder.close();
});

test('ERC-X reconnect closes on an invalid or non-subset relay result', async () => {
  for (const result of [
    { relays: ['wss://foreign.example/'] },
    { relays: ['wss://a.example/'], extra: 1 },
  ]) {
    const { a, b, initiator, responder } = await connected();
    await initiator.select(['session_reconnect']);
    b.deliver = false;
    const reconnecting = initiator.reconnect();
    await Bun.sleep(5);
    const request = JSON.parse(a.sent.at(-1)!.payload) as { id: number };
    a.handler?.(b.publicKey, JSON.stringify({ id: request.id, result }));
    await expect(reconnecting).rejects.toThrow('reconnect result is invalid');
    expect(initiator.state.status).toBe('closed');
    void responder.close();
  }
});

test('ERC-X waitForSession resolves multiple concurrent waiters', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const first = initiator.waitForSession(1_000);
  const second = initiator.waitForSession(1_000);
  const accepting = responder.accept(invite);
  const [stateOne, stateTwo] = await Promise.all([first, second, accepting]);
  expect(stateOne.status).toBe('active');
  expect(stateTwo.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a late pairing publication cannot activate a replacement attempt', async () => {
  const { a } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 30,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const first = parseErcXConnectorUri(invite);
  const peer = getPublicKey(generateSecretKey());
  const send = a.send.bind(a);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Hold the first attempt's confirmation reply until after the reset.
  a.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { id?: number }).id === 2) await gate;
    await send(recipient, payload);
  };
  initiator.handle('noop', () => true);
  a.handler?.(peer, connectRequest(1, {
    version: '1', role: 'wallet', secret: first.secret, envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'],
  }));
  await Bun.sleep(5);
  a.handler?.(peer, JSON.stringify({ id: 2, method: 'session_ping', params: {} }));
  await Bun.sleep(60);
  expect(initiator.state.status).toBe('idle');

  const next = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const parsed = parseErcXConnectorUri(next);
  const replacement = getPublicKey(generateSecretKey());
  a.handler?.(replacement, connectRequest(3, {
    version: '1', role: 'wallet', secret: parsed.secret, envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'],
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('connecting');
  release();
  await Bun.sleep(10);
  // The old reply resolved, but it belongs to the previous attempt.
  expect(initiator.state.status).toBe('connecting');
  a.handler?.(replacement, JSON.stringify({ id: 4, method: 'session_ping', params: {} }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  expect(initiator.state.remotePubkey).toBe(replacement);
  void initiator.close();
});

test('a stalled Accept publication still expires the claimed invitation', async () => {
  const { a } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 20,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const parsed = parseErcXConnectorUri(invite);
  const peer = getPublicKey(generateSecretKey());
  const send = a.send.bind(a);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  a.send = async (recipient, payload) => {
    if (Object.hasOwn(JSON.parse(payload), 'result')) await gate;
    await send(recipient, payload);
  };
  a.handler?.(peer, connectRequest(1, {
    version: '1', role: 'wallet', secret: parsed.secret, envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'],
  }));
  await Bun.sleep(50);
  expect(initiator.state.status).toBe('idle');
  release();
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('idle');
  await initiator.close();
});

test('reconnect is refused while an inbound application handler is pending', async () => {
  const { a, b, initiator, responder } = await connected();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  responder.handle('slow', async () => { await gate; return 'done'; });
  await initiator.select(['slow', 'session_reconnect']);
  await responder.select(['session_reconnect']);
  const pending = initiator.request('slow');
  await Bun.sleep(5);
  await expect(responder.reconnect()).rejects.toThrow('busy');
  // Do not deliver the refusal to the real peer, which did not send this id.
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 9_001, method: 'session_reconnect', params: { pubkey: 'c'.repeat(64) },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(b.sent.at(-1)!.payload) as { id: number; error?: { code?: number } };
  expect(reply.id).toBe(9_001);
  expect(reply.error?.code).toBe(-32002);
  expect(responder.state.status).toBe('active');
  b.deliver = true;
  release();
  expect(await pending).toBe('done');
  await responder.reconnect();
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('reconnect confirmation requires a successful ping', async () => {
  const { b, initiator } = await connected();
  await initiator.select(['session_reconnect']);
  // The peer accepts the reconnect but answers the new-key ping falsely.
  const send = b.send.bind(b);
  b.send = async (recipient, payload) => {
    const value = JSON.parse(payload) as { method?: string; result?: unknown };
    if (!Object.hasOwn(value, 'method') && value.result === true) value.result = false;
    await send(recipient, JSON.stringify(value));
  };
  try {
    await expect(initiator.reconnect()).rejects.toThrow('confirmation failed');
    expect(initiator.state.status).toBe('closed');
  } finally {
    b.send = send;
  }
});

test('incoming reconnect confirmation rejects unknown ping params', async () => {
  const { a, b, initiator, responder } = await connected();
  // Admit an inbound reconnect from the peer.
  await responder.select(['session_reconnect']);
  const next = getPublicKey(generateSecretKey());
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9_100, method: 'session_reconnect', params: { pubkey: next },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('reconnecting');
  // A malformed bound-peer control closes instead of consuming the plan.
  a.handler?.(next, JSON.stringify({
    id: 9_101, method: 'session_ping', params: { unexpected: true },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('incoming reconnect confirmation accepts an exact empty ping', async () => {
  const { a, b, initiator, responder } = await connected();
  await responder.select(['session_reconnect']);
  const next = getPublicKey(generateSecretKey());
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9_200, method: 'session_reconnect', params: { pubkey: next },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('reconnecting');
  a.handler?.(next, JSON.stringify({ id: 9_201, method: 'session_ping', params: {} }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  expect(initiator.state.remotePubkey).toBe(next);
  void initiator.close();
  void responder.close();
});

test('reserved session names cannot be registered or batched', async () => {
  const registry = new ErcXMethodRegistry('dapp', {
    hasInbound: () => true,
  });
  expect(() => registry.handle('session_future', () => 'ran')).toThrow('reserved');
  registry.handle('echo', () => 'ok');
  const result = await registry.batch({
    id: 31, method: 'session_batch',
    params: { requests: [{ id: 32, method: 'session_future', params: [] }] },
  }).catch((error: Error) => error);
  expect(result).toBeInstanceOf(Error);
});

test('batch and provider events reject unknown members', () => {
  const registry = new ErcXMethodRegistry('dapp', { hasInbound: () => true });
  registry.handle('echo', () => 'ok');
  expect(() => providerEvent({ name: 'chainChanged', value: '0x1', extra: true }))
    .toThrow('event is invalid');
  expect(providerEvent({ name: 'chainChanged', value: '0x1' }))
    .toEqual({ name: 'chainChanged', value: '0x1' });
  return expect(registry.batch({
    id: 41, method: 'session_batch',
    params: { requests: [{ id: 42, method: 'echo', params: [] }], extra: true },
  })).rejects.toThrow('batch is invalid');
});

test('a completed payload transfer rejects a conflicting commit tuple', async () => {
  const payloads = new ErcXPayloads(() => 1_000);
  const bytes = new TextEncoder().encode('{}');
  const hash = bytesToHex(sha256(bytes));
  const transfer = 'a'.repeat(64);
  expect(payloads.part({
    transfer, index: 0, count: 1, sha256: hash,
    data: encodeBase64Url(bytes),
  })).toEqual({ accepted: true });
  const manifest = {
    transfer, count: 1, totalBytes: 2, sha256: hash, partsRoot: payloadPartsRoot([bytes]),
  };
  expect(await payloads.commit(manifest, async () => 'original')).toEqual({ result: 'original' });
  await expect(payloads.commit(
    { ...manifest, totalBytes: 3, sha256: 'b'.repeat(64), partsRoot: 'c'.repeat(64) },
    async () => 'second',
  )).rejects.toThrow('conflicts');
});
