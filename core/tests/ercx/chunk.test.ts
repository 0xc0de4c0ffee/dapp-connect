import { expect, test } from 'bun:test';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import type { PreparedEvent, ReceiveMetadata } from '../../src/transport/channel.ts';
import { Session } from 'dapp-connect/ercx';

function hash(...parts: string[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(parts.join('\0'))));
}

interface PreparedState {
  sender: string;
  recipient: string;
  plaintext: string;
  id: string;
}

class ChunkChannel implements ConnectionChannel {
  publicKey: string;
  relays: string[];
  peer: ChunkChannel | undefined;
  handler: ((sender: string, payload: string, metadata: ReceiveMetadata) => void) | undefined;
  readonly sent: string[] = [];
  readonly published: string[] = [];
  readonly prepared = new Map<PreparedEvent, PreparedState>();
  readonly stored = new Map<string, { sender: string; plaintext: string; metadata: ReceiveMetadata }>();
  drop: ((payload: string) => boolean) | undefined;
  maxEventChars = 12_000;
  constructor(secretKey: Uint8Array, relays: string[]) {
    this.publicKey = getPublicKey(secretKey);
    this.relays = relays;
  }
  async ready(): Promise<void> {}
  async send(recipient: string, payload: string): Promise<void> {
    this.sent.push(payload);
    this.#deliver(recipient, payload, hash(this.publicKey, String(this.sent.length), payload));
  }
  #deliver(recipient: string, payload: string, id: string): void {
    if (this.drop?.(payload)) return;
    const peer = this.peer;
    if (!peer || recipient !== peer.publicKey) return;
    queueMicrotask(() => peer.handler?.(this.publicKey, payload, {
      eventId: id,
      outerPubkey: hash('outer', this.publicKey),
    }));
  }
  subscribe(handler: (sender: string, payload: string) => void): () => void {
    this.handler = (sender, payload) => handler(sender, payload);
    return () => { this.handler = undefined; };
  }
  subscribeWithMetadata(
    handler: (sender: string, payload: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    this.handler = handler;
    return () => { if (this.handler === handler) this.handler = undefined; };
  }
  subscribeOnWithMetadata(
    relays: string[],
    handler: (sender: string, payload: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    this.relays = relays;
    return this.subscribeWithMetadata(handler);
  }
  subscribeOn(relays: string[], handler: (sender: string, payload: string) => void): () => void {
    this.relays = relays;
    return this.subscribe(handler);
  }
  setRelays(relays: string[]): void { this.relays = relays; }
  async canSend(_recipient: string, plaintext: string): Promise<boolean> {
    return plaintext.length <= this.maxEventChars;
  }
  async prepareEvent(recipient: string, plaintext: string): Promise<PreparedEvent> {
    if (plaintext.length > this.maxEventChars) throw new Error('relay limits');
    const id = hash('event', this.publicKey, plaintext);
    const prepared: PreparedEvent = Object.freeze({ id });
    this.prepared.set(prepared, {
      sender: this.publicKey, recipient, plaintext, id,
    });
    return prepared;
  }
  async publishPrepared(prepared: PreparedEvent): Promise<void> {
    const state = this.prepared.get(prepared);
    if (!state || state.sender !== this.publicKey) throw new Error('stale');
    this.prepared.delete(prepared);
    this.published.push(state.plaintext);
    this.stored.set(state.id, {
      sender: state.sender,
      plaintext: state.plaintext,
      metadata: { eventId: state.id, outerPubkey: hash('outer', state.sender) },
    });
    this.#deliver(state.recipient, state.plaintext, state.id);
  }
  async queryStored(_relays: string[], ids: readonly string[]): Promise<Array<{
    sender: string; plaintext: string; metadata: ReceiveMetadata;
  }>> {
    const peer = this.peer;
    if (!peer) return [];
    return ids.flatMap((id) => {
      const item = peer.stored.get(id);
      return item ? [item] : [];
    });
  }
}

function pair() {
  const a = new ChunkChannel(generateSecretKey(), ['wss://a.example/']);
  const b = new ChunkChannel(generateSecretKey(), ['wss://a.example/', 'wss://b.example/']);
  a.peer = b;
  b.peer = a;
  return { a, b };
}

const CHUNK_CONTROLS = ['session_chunk', 'session_chunk_ready'] as const;

async function connected(options: {
  requestTimeoutMs?: number;
} = {}) {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp',
    ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp',
    ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  return { a, b, initiator, responder };
}

function echo(responder: Session) {
  const calls: unknown[] = [];
  responder.handle('eth_call', (params) => {
    calls.push(params);
    return Array.isArray(params) ? params[0] : params;
  });
  return calls;
}

test('chunked request and chunked response transfer once with ready-gated events', async () => {
  const { a, b, initiator, responder } = await connected();
  const calls = echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  const payload = 'abc'.repeat(40_000);
  expect(await initiator.requestChunked('eth_call', [payload])).toBe(payload);
  expect(calls).toHaveLength(1);

  const sentHeaders = a.sent.filter((item) => item.includes('"method":"session_chunk"'));
  expect(sentHeaders).toHaveLength(1);
  const header = JSON.parse(sentHeaders[0]!) as {
    params: { events: string[]; totalBytes: number; sha256: string };
  };
  expect(header.params.events.length).toBeGreaterThan(1);
  expect(header.params.totalBytes).toBeGreaterThan(payload.length);
  expect(header.params.events.every((id) => /^[0-9a-f]{64}$/.test(id))).toBe(true);

  // Every sender chunk plaintext is routed as chunk bytes, not JSON.
  const requestChunks = a.published.filter((item) => item.startsWith('chunk:v1:'));
  expect(requestChunks).toHaveLength(header.params.events.length);
  expect(a.published.length).toBe(header.params.events.length);

  const responseHeader = b.sent
    .map((item) => JSON.parse(item) as Record<string, unknown>)
    .find((item) => item.chunks !== undefined);
  expect(responseHeader).toBeDefined();
  const responseChunks = b.published.filter((item) => item.startsWith('chunk:v1:'));
  expect(responseChunks.length).toBeGreaterThan(1);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('ordinary request receives a chunked response without closing the session', async () => {
  const { b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  const payload = 'response-'.repeat(30_000);
  expect(await initiator.request('eth_call', [payload])).toBe(payload);
  expect(b.published.filter((item) => item.startsWith('chunk:v1:')).length)
    .toBeGreaterThan(1);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('response chunking is automatic only when one event cannot carry it', async () => {
  const { b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  expect(await initiator.request('eth_call', ['small'])).toBe('small');
  expect(b.published.filter((item) => item.startsWith('chunk:v1:'))).toHaveLength(0);
  const payload = 'auto-'.repeat(5_000);
  expect(await initiator.request('eth_call', [payload])).toBe(payload);
  expect(b.published.filter((item) => item.startsWith('chunk:v1:')).length)
    .toBeGreaterThan(0);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('an invalid chunk descriptor fails the call locally without closing', async () => {
  const { a, b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  // Suppress the responder's ordinary reply so only the injected header decides.
  a.drop = (payload) => payload.includes('"method":"eth_call"');
  const pending = initiator.request('eth_call', []);
  await Bun.sleep(5);
  const request = JSON.parse(a.sent.at(-1)!) as { id: number };
  // A malformed descriptor is a local failure, not a session close.
  a.handler?.(b.publicKey, JSON.stringify({
    id: request.id,
    chunks: { events: ['not-hex'], totalBytes: 0, sha256: 'f'.repeat(64) },
  }), { eventId: 'a'.repeat(64), outerPubkey: b.publicKey });
  await expect(pending).rejects.toThrow('chunk response');
  expect(initiator.state.status).toBe('active');
  // A late ordinary response for the same id must be ignored, not completed.
  a.handler?.(b.publicKey, JSON.stringify({ id: request.id, result: 'late' }), {
    eventId: 'b'.repeat(64), outerPubkey: b.publicKey,
  });
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('chunk controls cannot be disabled through optional controls', async () => {
  const { a, b } = pair();
  const plain = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp',
  });
  expect(plain.capabilities()).toContain('session_chunk');
  expect(plain.capabilities()).toContain('session_chunk_ready');
  const configured = new Session({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays,
    profile: 'dapp', optionalControls: [],
  });
  expect(configured.capabilities()).toContain('session_chunk');
  expect(configured.capabilities()).toContain('session_chunk_ready');
  await configured.close();
  expect(() => new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp', optionalControls: ['session_chunk'],
  })).toThrow('optional controls');
  await plain.close();
});

test('mid-range relay limits reduce chunk size without changing the relay set', async () => {
  const { a, b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  a.maxEventChars = 1_600;
  b.maxEventChars = 1_600;
  const value = 'm'.repeat(8_000);
  expect(await initiator.requestChunked('eth_call', [value])).toBe(value);
  expect(a.published.length).toBeGreaterThan(1);
  expect(a.published.every((part) => part.length <= 1_600)).toBe(true);
  expect(initiator.state.relays).toEqual(['wss://a.example/']);
  await initiator.close();
  await responder.close();
});

test('too-small relay limits reject a chunk transfer without publishing chunks', async () => {
  const { a, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  a.maxEventChars = 100;
  await expect(initiator.requestChunked('eth_call', ['m'.repeat(8_000)]))
    .rejects.toThrow('relay limits');
  expect(a.published).toHaveLength(0);
  await initiator.close();
  await responder.close();
});

test('stored chunk lookup recovers a missed live chunk', async () => {
  const { a, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  a.drop = (payload) => payload.startsWith('chunk:v1:');
  const payload = 'stored-'.repeat(2_000);
  expect(await initiator.requestChunked('eth_call', [payload], {
    timeoutMs: 250,
  })).toBe(payload);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('readiness that never arrives rejects the chunked call and leaves the session active', async () => {
  const { a, b, initiator, responder } = await connected({ requestTimeoutMs: 100 });
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  // Drop the receiver's readiness request so the sender never publishes chunks.
  b.drop = (payload) => payload.includes('session_chunk_ready');
  await expect(initiator.requestChunked('eth_call', ['x'.repeat(20_000)], {
    timeoutMs: 100,
  })).rejects.toThrow('timed out');
  expect(a.published).toHaveLength(0);
  await Bun.sleep(10);
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('an unsolicited chunk event is ignored without staging or closing', async () => {
  const { a, b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  b.handler?.(a.publicKey, 'chunk:v1:eA', {
    eventId: 'c'.repeat(64), outerPubkey: b.publicKey,
  });
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  expect(await initiator.request('eth_call', ['ok'])).toBe('ok');
  await initiator.close();
  await responder.close();
});

test('a chunk header from an unbound sender cannot reserve or fail a pending call', async () => {
  const { a, b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  a.drop = (payload) => payload.includes('"method":"eth_call"');
  const pending = initiator.request('eth_call', []);
  await Bun.sleep(5);
  const request = JSON.parse(a.sent.at(-1)!) as { id: number };
  a.handler?.(hash('other-sender'), JSON.stringify({
    id: request.id,
    chunks: { events: ['d'.repeat(64)], totalBytes: 1, sha256: 'e'.repeat(64) },
  }), { eventId: 'd'.repeat(64), outerPubkey: hash('outer', 'other') });
  // The pending call remains eligible for its bound peer's ordinary response.
  a.handler?.(b.publicKey, JSON.stringify({ id: request.id, result: 'bound' }), {
    eventId: 'f'.repeat(64), outerPubkey: b.publicKey,
  });
  expect(await pending).toBe('bound');
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('closing a session rejects an in-flight chunked call and clears readiness', async () => {
  const { a, b, initiator, responder } = await connected({ requestTimeoutMs: 5_000 });
  echo(responder);
  await initiator.select(['eth_call', ...CHUNK_CONTROLS]);
  await responder.select(['eth_call', ...CHUNK_CONTROLS]);
  b.drop = (payload) => payload.includes('session_chunk_ready');
  const pending = initiator.requestChunked('eth_call', ['x'.repeat(20_000)]);
  await Bun.sleep(5);
  await initiator.close();
  await expect(pending).rejects.toThrow('closed');
  expect(a.published).toHaveLength(0);
  await responder.close();
});


test('malformed or colliding prepared event IDs reject before any chunk publishes', async () => {
  const { a, b, initiator, responder } = await connected();
  echo(responder);
  await initiator.select(['eth_call']);
  await responder.select(['eth_call']);
  const original = a.prepareEvent.bind(a);
  a.prepareEvent = async () => ({ id: 'not-hex' });
  try {
    await expect(initiator.requestChunked('eth_call', ['x'.repeat(20_000)]))
      .rejects.toThrow('event ID is invalid');
    expect(a.published).toHaveLength(0);
  } finally {
    a.prepareEvent = original;
  }
  a.prepareEvent = async (recipient, plaintext) => {
    const prepared = await original(recipient, plaintext);
    return { id: 'a'.repeat(64) };
  };
  try {
    await expect(initiator.requestChunked('eth_call', ['x'.repeat(20_000)]))
      .rejects.toThrow('collided');
    expect(a.published).toHaveLength(0);
  } finally {
    a.prepareEvent = original;
  }
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
  void b;
});
