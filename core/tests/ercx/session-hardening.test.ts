import { expect, test } from 'bun:test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import { Session, parseConnectorUri } from 'dapp-connect/ercx';
import { RequestTracker } from '../../src/rpc.ts';
import { MethodRegistry } from '../../src/methods/registry.ts';
import { providerEvent } from '../../src/methods/provider-event.ts';
import { sessionProfile } from '../../src/profiles.ts';
import type { PreparedEvent, ReceiveMetadata } from '../../src/transport/channel.ts';

class Channel implements ConnectionChannel {
  publicKey: string;
  relays: string[];
  peer: Channel | undefined;
  handler: ((sender: string, payload: string) => void) | undefined;
  sent: Array<{ recipient: string; payload: string; relays?: string[] }> = [];
  failNext = false;
  deliver = true;
  unsubscribeThrows = false;
  setRelaysFailCount = 0;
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
    return () => {
      if (this.unsubscribeThrows) throw new Error('unsubscribe failed');
      if (this.handler === handler) this.handler = undefined;
    };
  }
  subscribeOn(
    relays: string[],
    handler: (sender: string, payload: string) => void,
  ): () => void {
    this.relays = relays;
    return this.subscribe(handler);
  }
  setRelays(relays: string[]): void {
    if (this.setRelaysFailCount > 0) {
      this.setRelaysFailCount--;
      throw new Error('setRelays failed');
    }
    this.relays = relays;
  }
  async ready(): Promise<void> {}
  async canSend(): Promise<boolean> { return true; }
  async prepareEvent(): Promise<PreparedEvent> { return { id: '00'.repeat(32) }; }
  async publishPrepared(): Promise<void> {}
  subscribeWithMetadata(handler: (sender: string, payload: string, metadata: ReceiveMetadata) => void): () => void {
    return this.subscribe((sender, payload) =>
      handler(sender, payload, { eventId: '00'.repeat(32), outerPubkey: sender }));
  }
  subscribeOnWithMetadata(
    relays: string[],
    handler: (sender: string, payload: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    this.relays = relays;
    return this.subscribeWithMetadata(handler);
  }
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
  options: { profile?: 'dapp' | 'whisper'; requestTimeoutMs?: number } = {},
) {
  const { a, b } = channels;
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: options.profile ?? 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: options.profile ?? 'dapp',
    ...(options.requestTimeoutMs === undefined
      ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
  });
  return { initiator, responder };
}

async function connected(options: { profile?: 'dapp' | 'whisper' } = {}) {
  const channels = pair();
  const { initiator, responder } = endpoints(channels, options);
  const invite = await initiator.createInvite({
    scheme: options.profile ?? 'dapp', authority: 'app.eth',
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

test('claims the invite secret atomically and drops later connects', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b }, { requestTimeoutMs: 100 });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const attacker = getPublicKey(generateSecretKey());
  const other = getPublicKey(generateSecretKey());
  const params = (role: string) => ({
    version: '1', role, secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  });
  const accepting = responder.accept(invite);
  // Two senders race with the same valid secret before the real peer arrives.
  a.handler?.(attacker, connectRequest(50, params('intruder')));
  a.handler?.(other, connectRequest(51, params('second')));
  await Bun.sleep(10);
  // Only the first binds; the second is dropped without a reply.
  expect(a.sent).toHaveLength(1);
  expect(a.sent[0]!.recipient).toBe(attacker);
  // The bound peer confirms capabilities and becomes active.
  a.handler?.(attacker, JSON.stringify({ id: 52, method: 'session_capabilities', params: {} }));
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('active');
  expect(initiator.state.remotePubkey).toBe(attacker);
  expect(initiator.state.remoteRole).toBe('intruder');
  // The legitimate peer is dropped too and its connect times out.
  await expect(accepting).rejects.toThrow('timed out');
  await responder.close();
  // The bound peer is the attacker; the close handshake goes unanswered.
  void initiator.close();
});

test('createInvite rejects an already-expired invitation expiry', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  await expect(initiator.createInvite({
    scheme: 'dapp', authority: 'app.eth', expiry: Math.floor(Date.now() / 1000),
  })).rejects.toThrow('expired');
  expect(initiator.state.status).toBe('idle');
  expect(a.sent).toHaveLength(0);
  await initiator.close();
});

test('drops wrong-secret and malformed connects without a reply', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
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

test('drops malformed relays without consuming the invite', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  // Malformed relay lists are dropped before the secret claim.
  for (const [id, relays] of [
    [1, []], [2, ['not-a-url']], [3, Array(9).fill('wss://a.example')],
  ] as const) {
    a.handler?.(b.publicKey, connectRequest(id, {
      version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
      relays, methods: ['session_chunk', 'session_chunk_ready'],
    }));
  }
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  // The invitation is still claimable by a later valid peer.
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('burns the invite when the relay intersection is empty', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const waiting = initiator.waitForSession(1_000);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://other.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  expect(a.sent).toHaveLength(0);
  await initiator.close();
});

test('responder buffers early requests from the bound peer', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const peer = b.publicKey;
  a.handler?.(peer, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('connecting');
  // An early select from the bound peer is buffered until confirmation.
  a.handler?.(peer, JSON.stringify({
    id: 2, method: 'session_select',
    params: { methods: ['eth_chainId', 'session_chunk', 'session_chunk_ready'] },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('connecting');
  a.handler?.(peer, JSON.stringify({ id: 3, method: 'session_capabilities', params: {} }));
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('active');
  expect(initiator.selectedInbound).toEqual(['session_chunk', 'session_chunk_ready']);
  const replies = a.sent.map((item) => JSON.parse(item.payload) as { id?: number; result?: unknown });
  expect(replies.find((reply) => reply.id === 2)?.result).toEqual({
    methods: ['session_chunk', 'session_chunk_ready'],
  });
  void initiator.close();
});

test('drops early requests beyond the 32-entry buffer', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const peer = b.publicKey;
  a.handler?.(peer, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(5);
  for (let id = 11; id <= 44; id++) {
    a.handler?.(peer, JSON.stringify({ id, method: 'session_ping', params: {} }));
  }
  a.handler?.(peer, JSON.stringify({ id: 45, method: 'session_capabilities', params: {} }));
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('active');
  const replies = a.sent.map((item) => JSON.parse(item.payload) as { id?: unknown; method?: unknown });
  const pings = replies.filter((reply) =>
    typeof reply.id === 'number' && reply.id >= 11 && reply.id <= 44);
  expect(pings).toHaveLength(32);
  expect(replies.some((reply) => reply.id === 43 || reply.id === 44)).toBe(false);
  void initiator.close();
});

test('replies to session_connect on the relay intersection only', async () => {
  const a = new Channel(generateSecretKey(), ['wss://a.example', 'wss://b.example']);
  const b = new Channel(generateSecretKey(), ['wss://a.example']);
  a.peer = b;
  b.peer = a;
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(a.sent).toHaveLength(2);
  for (const item of a.sent) expect(item.relays).toEqual(['wss://a.example/']);
  await initiator.close();
  await responder.close();
});

test('exposes the peer-claimed origin on both session states', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  expect(initiator.state.remoteOrigin).toBeUndefined();
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.example' });
  const accepting = responder.accept(invite, { origin: 'https://wallet.example' });
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.remoteOrigin).toBe('https://wallet.example');
  expect(responder.state.remoteOrigin).toBe('https://app.example');
  await initiator.close();
  await responder.close();
});

test('response publish failure does not close the session', async () => {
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

test('connect reply publish failure resets the initiator to idle', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b }, { requestTimeoutMs: 100 });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const waiting = initiator.waitForSession(1_000);
  a.failNext = true;
  const accepting = responder.accept(invite);
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  await expect(accepting).rejects.toThrow('timed out');
  await responder.close();
  await initiator.close();
});

test('still closes locally when a session_close reply fails to publish', async () => {
  const { a, b, initiator, responder } = await connected();
  a.failNext = true;
  a.handler?.(b.publicKey, JSON.stringify({ id: 7, method: 'session_close', params: {} }));
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('session_event on whisper returns 4200 without closing', async () => {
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

test('malformed session_event on dapp still closes the session', async () => {
  const { a, b, initiator, responder } = await connected();
  await responder.select(['session_event']);
  a.handler?.(b.publicKey, JSON.stringify({
    id: 8, method: 'session_event', params: { name: 'bogus', value: 1 },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('rejects unknown members in session_connect params', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], topic: 'extra',
  }));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  await initiator.close();
});

test('drops invalid Connect methods before claiming the secret', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const params = (methods?: unknown) => ({
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'],
    ...(methods === undefined ? {} : { methods }),
  });
  // Malformed, unsorted, duplicated, over-bound, and missing lists all drop
  // silently without consuming the one-time secret.
  a.handler?.(b.publicKey, connectRequest(1, params('not-an-array')));
  a.handler?.(b.publicKey, connectRequest(2, params(['eth_chainId', 'eth_call'])));
  a.handler?.(b.publicKey, connectRequest(3, params(['eth_call', 'eth_call'])));
  a.handler?.(b.publicKey, connectRequest(4, params(
    Array.from({ length: 65 }, (_, index) => `m${index}`),
  )));
  a.handler?.(b.publicKey, connectRequest(5, params()));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  // The unclaimed secret still admits the well-formed request.
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('dapp rejects Connect methods missing chunk controls', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], methods: [],
  }));
  await Bun.sleep(10);
  expect(a.sent).toHaveLength(0);
  expect(initiator.state.status).toBe('connecting');
  await initiator.close();
});

test('rejects unknown members in the session_connect result', async () => {
  const { a, b } = pair();
  b.deliver = false;
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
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

test('closes on unknown members in control params', async () => {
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
    ]);
    a.handler?.(b.publicKey, JSON.stringify(request));
    await Bun.sleep(5);
    expect(initiator.state.status).toBe('closed');
    void responder.close();
  }
});

test('batch excludes permission and subscription methods', async () => {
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

test('wholly rejected session_batch replies -32602 and stays active', async () => {
  const { a, b, initiator, responder } = await connected();
  // The initiator's selection is what makes the responder admit the batch.
  await initiator.select(['session_batch']);
  // These injected requests are not tracked by the initiator; keep the error
  // replies from arriving as unsolicited responses that would close it.
  b.deliver = false;
  const cases = [
    // Duplicate item ids and reserved session methods both fail the whole batch.
    [
      { id: 70, method: 'eth_chainId', params: [] },
      { id: 70, method: 'eth_chainId', params: [] },
    ],
    [{ id: 71, method: 'session_future', params: [] }],
    // A malformed item (missing id) must reject the whole batch as invalid
    // params rather than surfacing as an internal handler error.
    [{ method: 'eth_chainId', params: [] }],
    [{ id: 'not-a-number', method: 'eth_chainId', params: [] }],
  ];
  for (const [index, requests] of cases.entries()) {
    const id = 80 + index;
    b.handler?.(a.publicKey, JSON.stringify({
      id, method: 'session_batch', params: { requests },
    }));
    await Bun.sleep(5);
    const reply = JSON.parse(b.sent.at(-1)!.payload) as {
      id: number; result?: unknown; error?: { code: number };
    };
    expect(reply.id).toBe(id);
    expect(reply.result).toBeUndefined();
    expect(reply.error?.code).toBe(-32602);
    expect(responder.state.status).toBe('active');
  }
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  b.deliver = true;
  await initiator.close();
  await responder.close();
});

test('received-request dedupe is time bounded and drops when full', () => {
  let now = 1_000_000;
  const tracker = new RequestTracker(() => now);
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

test('session_connect skips dedupe before activation', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  // A wrong-secret connect with id 1 from the responder's own key must not
  // record (sender, 1), so the real accept (also id 1) still activates.
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret: 'f'.repeat(64), envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(5);
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('dedupes a replayed session_connect after activation', async () => {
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

test('application operations are rejected while a reconnect is pending', async () => {
  const { a, b, initiator, responder } = await connected();
  await initiator.select(['eth_chainId', 'session_event', 'session_batch', 'session_reconnect']);
  await responder.select(['session_reconnect']);
  a.deliver = false;
  const next = getPublicKey(generateSecretKey());
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9_000, method: 'session_reconnect', params: { pubkey: next },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('reconnecting');
  await expect(initiator.ping()).rejects.toThrow('session is not active');
  await expect(initiator.select(['eth_chainId'])).rejects.toThrow('session is not active');
  await expect(initiator.batch([{ id: 1, method: 'eth_chainId' }]))
    .rejects.toThrow('session is not active');
  await expect(initiator.emit({ name: 'chainChanged', value: '0x2' }))
    .rejects.toThrow('session is not active');
  expect(initiator.state.status).toBe('reconnecting');
  await initiator.close();
  void responder.close();
});

test('reconnect closes on an invalid or non-subset relay result', async () => {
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

test('waitForSession resolves multiple concurrent waiters', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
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
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 30,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const first = parseConnectorUri(invite);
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
    retention: 0, relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(5);
  a.handler?.(peer, JSON.stringify({ id: 2, method: 'session_capabilities', params: {} }));
  await Bun.sleep(60);
  expect(initiator.state.status).toBe('idle');

  const next = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const parsed = parseConnectorUri(next);
  const replacement = getPublicKey(generateSecretKey());
  a.handler?.(replacement, connectRequest(3, {
    version: '1', role: 'wallet', secret: parsed.secret, envelope: 'nip59',
    retention: 0, relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('connecting');
  release();
  await Bun.sleep(10);
  // The old reply resolved, but it belongs to the previous attempt.
  expect(initiator.state.status).toBe('connecting');
  a.handler?.(replacement, JSON.stringify({ id: 4, method: 'session_capabilities', params: {} }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  expect(initiator.state.remotePubkey).toBe(replacement);
  // The confirmation reply echoes the Accept method snapshot exactly.
  expect(JSON.parse(a.sent.at(-1)!.payload)).toEqual({
    id: 4, result: { methods: initiator.capabilities() },
  });
  void initiator.close();
});

test('a stalled Accept publication still expires the claimed invitation', async () => {
  const { a } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 20,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const parsed = parseConnectorUri(invite);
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
    retention: 0, relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(50);
  expect(initiator.state.status).toBe('idle');
  release();
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('idle');
  await initiator.close();
});

test('a stalled Accept publish cannot activate a later invitation', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    connectTimeoutMs: 20,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const parsed = parseConnectorUri(invite);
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
    retention: 0, relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await Bun.sleep(50);
  expect(initiator.state.status).toBe('idle');
  // A fresh invitation re-arms pairing before the stale Accept resolves.
  const second = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  release();
  await Bun.sleep(5);
  // The delayed publish resolves against a cleared attempt; it must not
  // finish the new invitation before any connect is claimed.
  expect(initiator.state.status).toBe('connecting');
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const accepting = responder.accept(second);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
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

test('a throwing inbound handler releases its inflight slot for reconnect', async () => {
  const { initiator, responder } = await connected();
  responder.handle('boom', () => { throw new Error('boom'); });
  await initiator.select(['boom', 'session_reconnect']);
  await responder.select(['session_reconnect']);
  await expect(initiator.request('boom')).rejects.toThrow('boom');
  // The failed handler still completes its inbound decrement, so the
  // inbound-busy guard no longer blocks the next selected reconnect.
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
  const registry = new MethodRegistry(sessionProfile('dapp'), {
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

test('a malformed batch item is a wholesale -32602 rejection', async () => {
  const registry = new MethodRegistry(sessionProfile('dapp'), { hasInbound: () => true });
  registry.handle('echo', () => 'ok');
  for (const requests of [
    [{ method: 'echo', params: [] }],
    [{ id: 'x', method: 'echo', params: [] }],
    [{ id: 51, method: '', params: [] }],
    [null],
  ]) {
    const error = await registry.batch({
      id: 50, method: 'session_batch', params: { requests },
    }).catch((failure: Error & { code?: number }) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error & { code?: number }).code).toBe(-32602);
  }
});

test('batch and provider events reject unknown members', () => {
  const registry = new MethodRegistry(sessionProfile('dapp'), { hasInbound: () => true });
  registry.handle('echo', () => 'ok');
  expect(() => providerEvent({ name: 'chainChanged', value: '0x1', extra: true }))
    .toThrow('event is invalid');
  expect(providerEvent({ name: 'chainChanged', value: '0x1' }))
    .toEqual({ name: 'chainChanged', value: '0x1' });
  expect(() => providerEvent({ name: 'message', value: { type: 't', data: undefined } }))
    .toThrow('event is invalid');
  return expect(registry.batch({
    id: 41, method: 'session_batch',
    params: { requests: [{ id: 42, method: 'echo', params: [] }], extra: true },
  })).rejects.toThrow('batch is invalid');
});

test('disconnect event codes follow EIP-1193 CloseEvent status codes', () => {
  const disconnect = (code: number) => providerEvent({
    name: 'disconnect', value: { code, message: 'closed' },
  });
  for (const code of [999, 2000, 5000]) {
    expect(() => disconnect(code)).toThrow('event is invalid');
  }
  for (const code of [1000, 4900]) {
    expect(disconnect(code)).toEqual({
      name: 'disconnect', value: { code, message: 'closed' },
    });
  }
});

test('expires an unanswered local invitation without a waiter', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 30,
  });
  const firstKey = a.publicKey;
  try {
    const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const { secret } = parseConnectorUri(invite);
    expect(initiator.state.status).toBe('connecting');
    await Bun.sleep(60);
    expect(initiator.state.status).toBe('idle');
    // Idle reset rotated the ephemeral transport key.
    expect(a.publicKey).not.toBe(firstKey);
    expect(a.sent).toHaveLength(0);
    // A fresh invite claims a new window; the stale secret is dead.
    const next = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    expect(parseConnectorUri(next).secret).not.toBe(secret);
    a.handler?.(b.publicKey, connectRequest(1, {
      version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
      relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
    }));
    await Bun.sleep(10);
    expect(a.sent).toHaveLength(0);
    expect(initiator.state.status).toBe('connecting');
  } finally {
    await initiator.close();
  }
});

test('createInvite bounds subscription readiness', async () => {
  const a = new (class extends Channel {
    stalled = true;
    async ready(): Promise<void> {
      if (this.stalled) await new Promise<void>(() => undefined);
    }
  })(generateSecretKey(), ['wss://a.example']);
  const b = new Channel(generateSecretKey(), ['wss://a.example']);
  a.peer = b;
  b.peer = a;
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 30,
  });
  try {
    await expect(initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' }))
      .rejects.toThrow('readiness timed out');
    expect(initiator.state.status).toBe('idle');
    expect(a.sent).toHaveLength(0);
    // The timed-out attempt leaves no dangling waiter: a new invite works.
    a.stalled = false;
    const next = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    expect(parseConnectorUri(next).secret).toMatch(/^[0-9a-f]{64}$/);
    expect(initiator.state.status).toBe('connecting');
  } finally {
    await initiator.close();
  }
});

test('accept bounds subscription readiness and resets idle', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp',
  });
  const neverReady = new (class extends Channel {
    async ready(): Promise<void> { return new Promise<void>(() => undefined); }
  })(generateSecretKey(), ['wss://a.example']);
  neverReady.peer = a;
  a.peer = neverReady;
  const responder = new Session({
    channel: neverReady, publicKey: neverReady.publicKey, role: 'wallet',
    relays: neverReady.relays, profile: 'dapp', connectTimeoutMs: 30,
  });
  try {
    // The invitation comes from a separate ready channel.
    const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    await expect(responder.accept(invite)).rejects.toThrow('readiness timed out');
    expect(responder.state.status).toBe('idle');
    expect(neverReady.sent).toHaveLength(0);
  } finally {
    await initiator.close();
    await responder.close();
  }
});

test('ignores an Accept that arrives after the invite deadline', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 30,
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp', requestTimeoutMs: 50,
  });
  try {
    const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    await Bun.sleep(60);
    expect(initiator.state.status).toBe('idle');
    // The inviter reset, unsubscribed, and rotated; the delayed Connect times
    // out and cannot activate either side.
    await expect(responder.accept(invite)).rejects.toThrow('timed out');
    expect(responder.state.status).toBe('idle');
    expect(initiator.state.status).toBe('idle');
  } finally {
    await initiator.close();
    await responder.close();
  }
});

test('replies -32602 to an invalid request chainId without closing', async () => {
  const { a, b, initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  await initiator.select(['eth_chainId']);
  // The injected replies are untracked; keep them off the initiator.
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 40, method: 'eth_chainId', chainId: '0x01',
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(b.sent.at(-1)!.payload) as {
    id: number; error?: { code?: number };
  };
  expect(reply).toMatchObject({ id: 40, error: { code: -32602 } });
  expect(responder.state.status).toBe('active');
  b.deliver = true;
  expect(await initiator.request('eth_chainId')).toBe('0x1');
  // A request malformed on another member still closes the session.
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 41, method: 'eth_chainId', chainId: '0x01', params: 'bad',
  }));
  await Bun.sleep(5);
  expect(responder.state.status).toBe('closed');
  void initiator.close();
});

test('returns -32002 for an empty reconnect relay overlap', async () => {
  const { a, b, initiator, responder } = await connected();
  await initiator.select(['session_reconnect']);
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 9_002, method: 'session_reconnect',
    params: { pubkey: 'c'.repeat(64), relays: ['wss://foreign.example'] },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(b.sent.at(-1)!.payload) as {
    id: number; error?: { code?: number };
  };
  expect(reply).toMatchObject({ id: 9_002, error: { code: -32002 } });
  expect(responder.state.status).toBe('active');
  expect(responder.state.remotePubkey).toBe(a.publicKey);
  b.deliver = true;
  await initiator.close();
  await responder.close();
});

test('refuses reconnect while an inbound batch handler is pending', async () => {
  const { a, b, initiator, responder } = await connected();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  responder.handle('slow', async () => { await gate; return 'done'; });
  await initiator.select(['session_batch', 'session_reconnect', 'slow']);
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 60, method: 'session_batch',
    params: { requests: [{ id: 61, method: 'slow', params: [] }] },
  }));
  await Bun.sleep(5);
  b.handler?.(a.publicKey, JSON.stringify({
    id: 62, method: 'session_reconnect', params: { pubkey: 'c'.repeat(64) },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(b.sent.at(-1)!.payload) as {
    id: number; error?: { code?: number };
  };
  expect(reply).toMatchObject({ id: 62, error: { code: -32002 } });
  // The refused proposal rotated nothing: bound key and status are unchanged.
  expect(responder.state.status).toBe('active');
  expect(responder.state.remotePubkey).toBe(a.publicKey);
  release();
  await Bun.sleep(5);
  const batchReply = JSON.parse(b.sent.at(-1)!.payload) as {
    id: number; result?: { results?: Array<{ id: number; result?: unknown }> };
  };
  expect(batchReply.id).toBe(60);
  expect(batchReply.result?.results).toEqual([{ id: 61, result: 'done' }]);
  b.deliver = true;
  await initiator.close();
  await responder.close();
});

test('omits session_reconnect when the channel cannot rotate keys', async () => {
  const { a } = pair();
  const noRotation = new Channel(generateSecretKey(), ['wss://a.example']);
  Object.assign(noRotation, { createRotation: undefined });
  noRotation.peer = a;
  a.peer = noRotation;
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp',
  });
  const consumer = new Session({
    channel: noRotation, publicKey: noRotation.publicKey, role: 'wallet',
    relays: noRotation.relays, profile: 'dapp',
  });
  try {
    // Supported rotation still advertises the control; unsupported does not.
    expect(inviter.capabilities()).toContain('session_reconnect');
    expect(consumer.capabilities()).not.toContain('session_reconnect');
    expect(() => new Session({
      channel: noRotation, publicKey: noRotation.publicKey, role: 'wallet',
      relays: noRotation.relays, profile: 'dapp',
      optionalControls: ['session_reconnect'],
    })).toThrow('optional controls');

    const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const accepting = consumer.accept(invite);
    await inviter.waitForSession(2_000);
    await accepting;
    expect(consumer.state.status).toBe('active');

    // A select offer for the unsupported control admits nothing.
  expect(await inviter.select(['session_reconnect'])).toEqual(['session_chunk', 'session_chunk_ready']);

    // A manual inbound reconnect is refused without key mutation or close.
    noRotation.deliver = false;
    noRotation.handler?.(a.publicKey, JSON.stringify({
      id: 9_500, method: 'session_reconnect',
      params: { pubkey: 'c'.repeat(64), relays: ['wss://a.example'] },
    }));
    await Bun.sleep(5);
    const reply = JSON.parse(noRotation.sent.at(-1)!.payload) as {
      id: number; error?: { code?: number };
    };
    expect(reply).toMatchObject({ id: 9_500, error: { code: 4100 } });
    expect(consumer.state.status).toBe('active');
    expect(consumer.state.remotePubkey).toBe(a.publicKey);
    expect(noRotation.publicKey).not.toBe('c'.repeat(64));
    noRotation.deliver = true;
  } finally {
    await inviter.close();
    await consumer.close();
  }
});

test('a failed accept leaves no stale remote binding for the next attempt', async () => {
  const a = new Channel(generateSecretKey(), ['wss://a.example']);
  const b = new Channel(generateSecretKey(), ['wss://z.example']);
  a.peer = b;
  b.peer = a;
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  await expect(responder.accept(invite)).rejects.toThrow('intersection');
  expect(responder.state.status).toBe('idle');
  expect(responder.state.remotePubkey).toBeUndefined();
  // The next attempt must not inherit the rejected URI's remote binding: a
  // forged response record from that pubkey is not sender-bound and cannot
  // reach the protocol-error path.
  await responder.createInvite({ scheme: 'dapp', authority: 'wallet.eth' });
  expect(responder.state.status).toBe('connecting');
  b.handler?.(a.publicKey, JSON.stringify({ id: 77, result: true }));
  await Bun.sleep(5);
  expect(responder.state.status).toBe('connecting');
  await initiator.close();
  await responder.close();
});

test('a claimed connect that fails after the claim burns back to idle', async () => {
  const { a, b } = pair();
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const waiting = initiator.waitForSession(1_000);
  // Only the post-claim setRelays call throws; the burn reset itself succeeds.
  a.setRelaysFailCount = 1;
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://a.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  expect(a.sent).toHaveLength(0);
  // The burned attempt rotated the transport key; a fresh invite pairs.
  const second = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(second);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a throwing unsubscribe cannot wedge the burn reset', async () => {
  const { a, b } = pair();
  const { initiator } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const { secret } = parseConnectorUri(invite);
  const waiting = initiator.waitForSession(1_000);
  a.unsubscribeThrows = true;
  a.handler?.(b.publicKey, connectRequest(1, {
    version: '1', role: 'wallet', secret, envelope: 'nip59', retention: 0,
    relays: ['wss://other.example'], methods: ['session_chunk', 'session_chunk_ready'],
  }));
  await expect(waiting).rejects.toThrow('connect failed');
  expect(initiator.state.status).toBe('idle');
  a.unsubscribeThrows = false;
  await initiator.close();
});

test('a throwing unsubscribe during close still rejects pending requests', async () => {
  const { a, b, initiator, responder } = await connected();
  responder.handle('slow', () => 'done');
  await initiator.select(['slow']);
  // Hold the application request on the wire so it stays pending through close.
  const send = a.send.bind(a);
  a.send = async (recipient, payload, relays) => {
    if ((JSON.parse(payload) as { method?: string }).method === 'slow') {
      a.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
      return;
    }
    await send(recipient, payload, relays);
  };
  const pending = initiator.request('slow', undefined, { timeoutMs: 5_000 }).then(
    () => 'resolved',
    (error: unknown) => (error as Error).message,
  );
  a.unsubscribeThrows = true;
  await initiator.close();
  expect(await pending).toContain('closed');
  a.unsubscribeThrows = false;
  void responder.close();
});

test('a busy refusal keeps the outgoing reconnect alive', async () => {
  // The local key must not lose precedence, or the refusal is a tie-break
  // rather than the busy path this regression covers.
  let a!: Channel;
  let b!: Channel;
  do {
    ({ a, b } = pair());
  } while (a.publicKey < b.publicKey);
  const { initiator, responder } = endpoints({ a, b });
  let releaseHandler!: () => void;
  const gate = new Promise<void>((resolve) => { releaseHandler = resolve; });
  initiator.handle('slow', async () => { await gate; return 'done'; });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  await responder.select(['slow', 'session_reconnect']);
  await initiator.select(['session_reconnect']);
  // Hold the peer's session_reconnect reply so the outgoing plan stays open.
  const send = b.send.bind(b);
  let held: string | undefined;
  let holding = true;
  b.send = async (recipient, payload, relays) => {
    if (holding && !Object.hasOwn(JSON.parse(payload), 'method')) {
      held = payload;
      b.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
      return;
    }
    await send(recipient, payload, relays);
  };
  const reconnecting = initiator.reconnect();
  await Bun.sleep(10);
  expect(held).toBeDefined();
  // An in-flight inbound application handler makes the peer proposal busy.
  a.deliver = false;
  a.handler?.(b.publicKey, JSON.stringify({ id: 9_300, method: 'slow', params: [] }));
  await Bun.sleep(5);
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9_301, method: 'session_reconnect', params: { pubkey: 'd'.repeat(64) },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(a.sent.at(-1)!.payload) as {
    id: number; error?: { code?: number };
  };
  expect(reply).toMatchObject({ id: 9_301, error: { code: -32002 } });
  expect(initiator.state.status).toBe('active');
  a.deliver = true;
  const finished = reconnecting.then(
    (state) => state.status,
    (error: unknown) => (error as Error).message,
  );
  holding = false;
  a.handler?.(b.publicKey, held!);
  expect(await finished).toBe('active');
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
  releaseHandler();
});

test('an invalid incoming reconnect proposal keeps the outgoing plan alive', async () => {
  // The local key must win precedence so the incoming proposal reaches
  // validation instead of being refused by the tie-break.
  let a!: Channel;
  let b!: Channel;
  do {
    ({ a, b } = pair());
  } while (a.publicKey < b.publicKey);
  const { initiator, responder } = endpoints({ a, b });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  await responder.select(['session_reconnect']);
  await initiator.select(['session_reconnect']);
  // Hold the peer's reply so the outgoing reconnect stays open.
  const send = b.send.bind(b);
  let held: string | undefined;
  let holding = true;
  b.send = async (recipient, payload, relays) => {
    if (holding && !Object.hasOwn(JSON.parse(payload), 'method')) {
      held = payload;
      b.sent.push({ recipient, payload, ...(relays === undefined ? {} : { relays }) });
      return;
    }
    await send(recipient, payload, relays);
  };
  const reconnecting = initiator.reconnect();
  await Bun.sleep(10);
  expect(held).toBeDefined();
  // An unsatisfiable incoming proposal must reply -32002 without cancelling
  // the outgoing reconnect we still expect to finish.
  // The injected request is untracked by the peer; keep the -32002 reply from
  // arriving there as an unsolicited response that would close it.
  a.deliver = false;
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9_600, method: 'session_reconnect',
    params: { pubkey: 'd'.repeat(64), relays: ['wss://foreign.example'] },
  }));
  await Bun.sleep(5);
  const reply = JSON.parse(a.sent.at(-1)!.payload) as {
    id: number; error?: { code?: number };
  };
  expect(reply).toMatchObject({ id: 9_600, error: { code: -32002 } });
  // The outgoing proposal is still pending, so the machine has not moved.
  expect(initiator.state.status).toBe('active');
  a.deliver = true;
  holding = false;
  a.handler?.(b.publicKey, held!);
  const outcome = await Promise.race([
    reconnecting.then((state) => state.status, (error: unknown) => (error as Error).message),
    Bun.sleep(100).then(() => 'timeout'),
  ]);
  expect(outcome).toBe('active');
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a failed reconnect-confirmation publish closes the responder', async () => {
  const { a, b, initiator, responder } = await connected();
  await initiator.select(['session_reconnect']);
  const next = getPublicKey(generateSecretKey());
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 9_400, method: 'session_reconnect', params: { pubkey: next },
  }));
  await Bun.sleep(5);
  expect(responder.state.status).toBe('reconnecting');
  b.failNext = true;
  b.handler?.(next, JSON.stringify({ id: 9_401, method: 'session_ping', params: {} }));
  await Bun.sleep(5);
  expect(responder.state.status).toBe('closed');
  void initiator.close();
});

test('waitForSession during reconnecting resolves when the peer finishes', async () => {
  const { a, b, initiator, responder } = await connected();
  await initiator.select(['session_reconnect']);
  const next = getPublicKey(generateSecretKey());
  b.deliver = false;
  b.handler?.(a.publicKey, JSON.stringify({
    id: 9_500, method: 'session_reconnect', params: { pubkey: next },
  }));
  await Bun.sleep(5);
  expect(responder.state.status).toBe('reconnecting');
  const waiting = responder.waitForSession(1_000);
  b.handler?.(next, JSON.stringify({ id: 9_501, method: 'session_ping', params: {} }));
  await expect(waiting).resolves.toMatchObject({ status: 'active' });
  expect(responder.state.remotePubkey).toBe(next);
  void initiator.close();
});


test('a failed reconnect reply publish closes the responder immediately', async () => {
  const { a, b, initiator, responder } = await connected();
  await initiator.select(['session_reconnect']);
  const next = getPublicKey(generateSecretKey());
  b.deliver = false;
  // Drop the reconnect reply publication before the peer ever learns the plan.
  const send = b.send.bind(b);
  b.send = async (recipient, payload) => {
    const value = JSON.parse(payload) as { result?: { relays?: string[] } };
    if (value.result?.relays !== undefined) throw new Error('publish failed');
    await send(recipient, payload);
  };
  try {
    b.handler?.(a.publicKey, JSON.stringify({
      id: 9_700, method: 'session_reconnect', params: { pubkey: next },
    }));
    await Bun.sleep(5);
    expect(responder.state.status).toBe('closed');
    expect(initiator.state.status).toBe('active');
  } finally {
    b.send = send;
    void initiator.close();
  }
});
