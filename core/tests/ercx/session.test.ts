import { expect, test } from 'bun:test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import {
  MAX_PADDING_BYTES, Session, createConnectorUri, encodeBase64Url,
} from 'dapp-connect/ercx';
import type { PreparedEvent, ReceiveMetadata } from '../../src/transport/channel.ts';

class Channel implements ConnectionChannel {
  publicKey: string;
  relays: string[];
  peer: Channel | undefined;
  handler: ((sender: string, payload: string) => void) | undefined;
  sent: string[] = [];
  admittedRelays?: (relays: readonly string[]) => string[];
  readonly steps: string[] = [];
  constructor(secretKey: Uint8Array, relays: string[]) {
    this.publicKey = getPublicKey(secretKey);
    this.relays = relays;
  }
  async send(_recipient: string, payload: string): Promise<void> {
    this.steps.push('send');
    this.sent.push(payload);
    const peer = this.peer;
    if (!peer) throw new Error('peer missing');
    queueMicrotask(() => peer.handler?.(this.publicKey, payload));
  }
  subscribe(handler: (sender: string, payload: string) => void): () => void {
    this.steps.push('subscribe');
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

test('every profile requires a chunk-capable channel', () => {
  const { a } = pair();
  const channel = Object.assign(Object.create(a) as Channel, { prepareEvent: undefined });
  const options = { channel, publicKey: a.publicKey, role: 'dapp', relays: a.relays };
  expect(() => new Session({ ...options, profile: 'dapp' }))
    .toThrow('chunk-capable channel');
  expect(() => new Session({ ...options, profile: 'whisper' }))
    .toThrow('chunk-capable channel');
  expect(() => new Session(options)).toThrow('chunk-capable channel');
});

test('first connect uses the invite envelope before subscription and send', async () => {
  for (const [envelope, retention] of [['nip44', 0], ['nip59', 60]] as const) {
    const { a, b } = pair();
    for (const channel of [a, b]) {
      Object.assign(channel, {
        setEnvelope(mode: 'nip59' | 'nip44', seconds: number) {
          channel.steps.push(`envelope:${mode}:${seconds}`);
        },
      });
    }
    const inviter = new Session({
      channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
      envelope, retention,
    });
    const consumer = new Session({
      channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    });
    const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const connecting = consumer.accept(invite);
    await connecting;
    expect(a.steps.slice(0, 2)).toEqual([`envelope:${envelope}:${retention}`, 'subscribe']);
    expect(b.steps.slice(0, 3)).toEqual([`envelope:${envelope}:${retention}`, 'subscribe', 'send']);
    expect(inviter.state.envelope).toBe(envelope);
    expect(consumer.state.retention).toBe(retention);
    await inviter.close();
    await consumer.close();
  }
});

test('rejects invalid timeout bounds', async () => {
  const { a } = pair();
  const base = {
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
  };
  expect(() => new Session({ ...base, connectTimeoutMs: 0 }))
    .toThrow('connect timeout');
  expect(() => new Session({ ...base, connectTimeoutMs: 1.5 }))
    .toThrow('connect timeout');
  expect(() => new Session({ ...base, requestTimeoutMs: -1 }))
    .toThrow('request timeout');
  expect(() => new Session({ ...base, requestTimeoutMs: Number.NaN }))
    .toThrow('request timeout');
  const session = new Session(base);
  await expect(session.waitForSession(0)).rejects.toThrow('session timeout');
});

async function connected() {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  return { a, b, initiator, responder };
}

test('session connects through the relay intersection', async () => {
  const { initiator, responder } = await connected();
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  expect(initiator.relays).toEqual(['wss://a.example/']);
  expect(responder.relays).toEqual(['wss://a.example/']);
  expect(initiator.state.remoteRole).toBe('wallet');
  expect(responder.state.remoteRole).toBe('dapp');
  await initiator.close();
  await responder.close();
});

test('rejects NIP-46 payloads on the shared direct kind', async () => {
  const { a, b, initiator, responder } = await connected();
  await responder.close();
  // A standard NIP-46 request uses a string id; requires a safe integer.
  a.handler?.(b.publicKey, JSON.stringify({ id: 'nip46-1', method: 'connect', params: [] }));
  await Bun.sleep(0);
  expect(initiator.state.status).toBe('closed');
  await initiator.close();
});

test('selection is directional and application requests stay correlated', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  responder.handle('eth_blockNumber', () => '0x10');
  const selected = await initiator.select(['eth_chainId', 'eth_blockNumber', 'session_batch']);
  expect(selected).toEqual([
    'eth_blockNumber', 'eth_chainId', 'session_batch', 'session_chunk', 'session_chunk_ready',
  ]);
  await expect(initiator.request('eth_accounts')).rejects.toThrow('not selected');
  expect(await initiator.request('eth_chainId')).toBe('0x1');

  const results = await initiator.batch([
    { id: 1, method: 'eth_chainId' },
    { id: 2, method: 'eth_blockNumber' },
  ]);
  expect(results).toEqual([
    { id: 1, result: '0x1' },
    { id: 2, result: '0x10' },
  ]);

  await initiator.close();
  await responder.close();
});

test('batch rejects control, wallet batch, and state-changing items', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  responder.handle('wallet_sendCalls', () => ({ id: '0x1' }));
  responder.handle('wallet_switchEthereumChain', () => null);
  await initiator.select([
    'eth_chainId', 'wallet_sendCalls', 'wallet_switchEthereumChain', 'session_batch',
  ]);
  await expect(initiator.batch([{ id: 1, method: 'wallet_sendCalls' }]))
    .rejects.toThrow('batch item');
  await expect(initiator.batch([{ id: 1, method: 'wallet_switchEthereumChain' }]))
    .rejects.toThrow('batch item');
  await expect(initiator.batch([{ id: 1, method: 'session_batch' }]))
    .rejects.toThrow('batch item');
  await initiator.close();
  await responder.close();
});

test('ignores responses from an unbound sender', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  responder.handle('eth_chainId', async () => {
    await Bun.sleep(20);
    return '0x1';
  });
  await initiator.select(['eth_chainId']);
  const pending = initiator.request('eth_chainId');
  await Bun.sleep(5);
  const request = JSON.parse(a.sent.at(-1)!) as { id: number };
  a.handler?.('f'.repeat(64), JSON.stringify({ id: request.id, result: 'spoofed' }));
  expect(await pending).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('closes on malformed envelope from the bound peer', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  a.handler?.(b.publicKey, 'not-json');
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('reconnect rotates the transport key and preserves selection', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  await initiator.select(['eth_chainId', 'session_reconnect']);
  const oldKey = initiator.publicKey;
  const state = await initiator.reconnect();
  expect(state.status).toBe('active');
  expect(state.localPubkey).not.toBe(oldKey);
  expect(initiator.selectedOutbound).toEqual([
    'eth_chainId', 'session_chunk', 'session_chunk_ready', 'session_reconnect',
  ]);
  expect(await initiator.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('reconnect can move the session to a different relay set', async () => {
  const relays = ['wss://a.example', 'wss://b.example'];
  const a = new Channel(generateSecretKey(), relays);
  const b = new Channel(generateSecretKey(), relays);
  a.peer = b;
  b.peer = a;
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  responder.handle('eth_chainId', () => '0x1');
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  await initiator.select(['eth_chainId', 'session_reconnect']);
  expect(initiator.relays).toEqual(['wss://a.example/', 'wss://b.example/']);
  await initiator.reconnect({ relays: ['wss://b.example'] });
  expect(initiator.relays).toEqual(['wss://b.example/']);
  expect(responder.relays).toEqual(['wss://b.example/']);
  expect(await initiator.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('simultaneous reconnects converge without closing the session', async () => {
  const { initiator, responder } = await connected();
  const oldInitiator = initiator.publicKey;
  const oldResponder = responder.publicKey;
  await initiator.select(['session_reconnect']);
  await responder.select(['session_reconnect']);
  const results = await Promise.allSettled([initiator.reconnect(), responder.reconnect()]);
  expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  expect([initiator.publicKey, responder.publicKey].filter((key) =>
    key !== oldInitiator && key !== oldResponder)).toHaveLength(1);
  await initiator.close();
  await responder.close();
});

test('closes an idle active session after the configured timeout', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    idleTimeoutMs: 30,
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  await Bun.sleep(120);
  expect(initiator.state.status).toBe('closed');
  await responder.close();
});

test('session profile must match the URI scheme', async () => {
  const { a, b } = pair();
  const dapp = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  await expect(dapp.createInvite({ scheme: 'whisper', authority: 'app.eth' }))
    .rejects.toThrow('scheme');

  const whisper = new Session({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays, profile: 'whisper',
  });
  const invite = await whisper.createInvite({ scheme: 'whisper', authority: 'app.eth' });
  await expect(dapp.accept(invite)).rejects.toThrow('scheme');
  await whisper.close();
  await dapp.close();
});

test('dapp invites pair under their own profile', async () => {
  const { a, b } = pair();
  for (const channel of [a, b]) {
    Object.assign(channel, { setEnvelope() {} });
  }
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', envelope: 'nip44',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp',
  });
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  expect(invite.startsWith('dapp://')).toBe(true);
  const accepting = consumer.accept(invite);
  await inviter.waitForSession();
  await accepting;
  consumer.handle('eth_chainId', () => '0x1');
  await inviter.select(['eth_chainId']);
  expect(await inviter.request('eth_chainId')).toBe('0x1');
  expect(consumer.state.envelope).toBe('nip44');
  await inviter.close();
  await consumer.close();
});

test('draft selection rejects a peer response omitting required chunk controls', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = consumer.accept(invite);
  await inviter.waitForSession();
  await accepting;
  const send = b.send.bind(b);
  b.send = async (recipient, payload) => {
    const response = JSON.parse(payload) as { result?: { methods?: string[] } };
    if (response.result?.methods?.includes('session_chunk')) {
      response.result.methods = [];
      payload = JSON.stringify(response);
    }
    await send(recipient, payload);
  };
  await expect(inviter.select([])).rejects.toThrow('missing chunk controls');
  expect(inviter.selectedOutbound).toEqual([]);
  await inviter.close();
  await consumer.close();
});

test('dapp pairing does not activate without the confirmation reply', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 100,
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp', connectTimeoutMs: 100,
  });
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const originalSend = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method === 'session_capabilities') {
      return;
    }
    await originalSend(recipient, payload);
  };
  const waiting = inviter.waitForSession(150);
  // accept() must run while the invitation is still live, and both rejections
  // need handlers attached synchronously: an expect().rejects chain suspends
  // the test until its promise settles, and a rejection observed while no
  // handler is attached is reported as unhandled.
  const accepting = consumer.accept(invite);
  const acceptFailure = accepting.catch((error: unknown) => error);
  const waitFailure = waiting.catch((error: unknown) => error);
  const acceptedError = await acceptFailure;
  const waitedError = await waitFailure;
  expect(acceptedError).toBeInstanceOf(Error);
  expect((acceptedError as Error).message).toContain('timed out');
  expect(waitedError).toBeInstanceOf(Error);
  expect((waitedError as Error).message).toMatch(/connect failed|timed out/);
  expect(inviter.state.status).toBe('idle');
  expect(consumer.state.status).toBe('idle');
  await inviter.close();
  await consumer.close();
});

test('unconfirmed draft invitation expires without a waitForSession caller', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'signer', relays: a.relays,
    profile: 'whisper', connectTimeoutMs: 60,
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays,
    profile: 'whisper', connectTimeoutMs: 60,
  });
  const send = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method !== 'session_capabilities') {
      await send(recipient, payload);
    }
  };
  try {
    const invite = await inviter.createInvite({ scheme: 'whisper', authority: a.publicKey });
    await expect(consumer.accept(invite)).rejects.toThrow('timed out');
    await Bun.sleep(30);
    expect(inviter.state.status).toBe('idle');
  } finally {
    await inviter.close();
    await consumer.close();
  }
});

test('wallet-created whisper invitation admits peer-defined RPC in both directions', async () => {
  const { a, b } = pair();
  const wallet = new Session({
    channel: a, publicKey: a.publicKey, role: 'signer', relays: a.relays,
    profile: 'whisper',
  });
  const dapp = new Session({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays,
    profile: 'whisper',
  });
  wallet.handle('wallet_label', () => 'signer');
  dapp.handle('dapp_label', () => 'dapp');
  const invite = await wallet.createInvite({ scheme: 'whisper', authority: a.publicKey });
  const accepting = dapp.accept(invite);
  await wallet.waitForSession();
  await accepting;
  await dapp.select(['wallet_label']);
  await wallet.select(['dapp_label']);
  expect(await dapp.request('wallet_label')).toBe('signer');
  expect(await wallet.request('dapp_label')).toBe('dapp');
  expect(wallet.capabilities()).not.toContain('session_event');
  await wallet.close();
  await dapp.close();
});

test('early confirmation waits for connect reply publication', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  let releasePublish!: () => void;
  const publishAck = new Promise<void>((resolve) => { releasePublish = resolve; });
  let confirmSent!: () => void;
  const earlyConfirm = new Promise<void>((resolve) => { confirmSent = resolve; });
  const sendAccept = a.send.bind(a);
  a.send = async (recipient, payload) => {
    await sendAccept(recipient, payload);
    if (!Object.hasOwn(JSON.parse(payload), 'method')) await publishAck;
  };
  const sendConfirm = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method === 'session_capabilities') {
      confirmSent();
    }
    await sendConfirm(recipient, payload);
  };
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = consumer.accept(invite);
  const active = inviter.waitForSession();
  try {
    await earlyConfirm;
    expect(inviter.state.status).toBe('connecting');
    releasePublish();
    await accepting;
    await active;
    expect(inviter.state.status).toBe('active');
  } finally {
    releasePublish();
    await inviter.close();
    await consumer.close();
  }
});

test('one pairing waiter timing out does not cancel another waiter', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const send = a.send.bind(a);
  a.send = async (recipient, payload) => {
    if (Object.hasOwn(JSON.parse(payload), 'result')) await gate;
    await send(recipient, payload);
  };
  try {
    const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    const accepting = consumer.accept(invite);
    const short = inviter.waitForSession(20);
    const long = inviter.waitForSession(1_000);
    await expect(short).rejects.toThrow('timed out');
    expect(inviter.state.status).toBe('connecting');
    release();
    await accepting;
    expect((await long).status).toBe('active');
  } finally {
    release();
    await inviter.close();
    await consumer.close();
  }
});

test('dapp pairing rejects an Accept relay outside the invitation before confirmation', async () => {  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const originalSend = a.send.bind(a);
  a.send = async (recipient, payload) => {
    const response = JSON.parse(payload) as { result?: { relays?: string[] } };
    if (response.result?.relays) response.result.relays = ['wss://b.example/'];
    await originalSend(recipient, JSON.stringify(response));
  };
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  await expect(consumer.accept(invite)).rejects.toThrow('outside the invitation');
  expect(b.sent.some((payload) =>
    (JSON.parse(payload) as { method?: string }).method === 'session_capabilities')).toBe(false);
  expect(consumer.state.status).toBe('idle');
  await inviter.close();
  await consumer.close();
});

test('dapp pairing advertises methods without selecting and freezes the Accept snapshot', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  inviter.handle('inviter_method', () => 'inviter');
  consumer.handle('consumer_method', () => 'consumer');
  const sendConfirm = b.send.bind(b);
  b.send = async (recipient, payload) => {
    // Registered after the Accept snapshot: the confirmation must not see it.
    if ((JSON.parse(payload) as { method?: string }).method === 'session_capabilities') {
      inviter.handle('late_method', () => 'late');
    }
    await sendConfirm(recipient, payload);
  };
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = consumer.accept(invite);
  await inviter.waitForSession();
  await accepting;
  const connect = JSON.parse(b.sent[0]!) as { params: { methods: string[] } };
  expect(connect.params.methods).toContain('consumer_method');
  const replies = a.sent
    .map((payload) => JSON.parse(payload) as { result?: { methods?: string[] } })
    .filter((payload) => payload.result?.methods !== undefined);
  const [accepted, confirmed] = replies.map((reply) => reply.result!.methods!);
  expect(accepted).toContain('inviter_method');
  expect(confirmed).toEqual(accepted);
  expect(confirmed).not.toContain('late_method');
  // Advertisement is not selection: nothing is callable until session_select.
  expect(inviter.selectedInbound).toEqual([]);
  expect(consumer.selectedOutbound).toEqual([]);
  // After activation, capabilities report the dynamic list and ping still works.
  expect(await consumer.remoteCapabilities()).toContain('late_method');
  await consumer.ping();
  await inviter.close();
  await consumer.close();
});

test('dapp pairing fails when the confirmation does not echo the Accept methods', async () => {
  const { a, b } = pair();
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  let replies = 0;
  const send = a.send.bind(a);
  a.send = async (recipient, payload) => {
    const response = JSON.parse(payload) as { result?: { methods?: string[] } };
    if (response.result?.methods !== undefined && ++replies === 2) {
      response.result.methods = ['eth_chainId'];
    }
    await send(recipient, JSON.stringify(response));
  };
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const active = inviter.waitForSession(1_000);
  await expect(consumer.accept(invite)).rejects.toThrow('confirmation failed');
  expect(consumer.state.status).toBe('idle');
  // The inviter activated on publication of its reply even though the
  // consumer rejected the rewritten copy it received.
  expect((await active).status).toBe('active');
  void inviter.close();
  await consumer.close();
});

test('dapp refuses handler registration beyond the advertised method bound', () => {
  const { a } = pair();
  const session = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', optionalControls: [],
  });
  for (let index = 0; index < 62; index++) {
    session.handle(`m${index.toString().padStart(2, '0')}`, () => true);
  }
  expect(session.capabilities()).toHaveLength(64);
  expect(() => session.handle('m62', () => true)).toThrow('method limit');
  expect(session.capabilities()).toHaveLength(64);
  // Replacing an existing handler does not count toward the bound.
  expect(() => session.handle('m00', () => false)).not.toThrow();
});

test('rotates the transport key after a failed attempt', async () => {
  const { a } = pair();
  const session = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const key = session.publicKey;
  await expect(session.createInvite({
    scheme: 'dapp', authority: 'app.eth', envelope: 'nip44',
  })).rejects.toThrow('not supported');
  expect(session.publicKey).not.toBe(key);
  expect(session.state.localPubkey).toBe(session.publicKey);
});

test('validates application origins at the session boundary', () => {
  const { a } = pair();
  expect(() => new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    origin: 'http://app.example',
  })).toThrow('origin');
  expect(() => new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    origin: 'https://app.example/path',
  })).toThrow('origin');
});

test('createInvite derives the connection chain from the authority suffix', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth:137' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.chainId).toBe(137);
  expect(responder.state.chainId).toBe(137);
  await initiator.close();
  await responder.close();
});

test('padding byte count stays within the encoded field limit', () => {
  const { a } = pair();
  expect(encodeBase64Url(new Uint8Array(MAX_PADDING_BYTES))).toHaveLength(4_096);
  expect(() => new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    paddingBytes: 3_072,
  })).not.toThrow();
  expect(() => new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    paddingBytes: 3_073,
  })).toThrow('padding');
});

test('optional padding is ignored but present on the wire', async () => {
  const { a, b } = pair();
  const initiator = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', paddingBytes: 16,
  });
  const responder = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp', paddingBytes: 16,
  });
  const invite = await initiator.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  responder.handle('eth_chainId', () => '0x1');
  await initiator.select(['eth_chainId']);
  const request = initiator.request('eth_chainId');
  await Bun.sleep(2);
  const sent = JSON.parse(a.sent.at(-1)!) as { padding?: string };
  expect(typeof sent.padding).toBe('string');
  expect((sent.padding ?? '').length).toBeGreaterThan(0);
  expect(await request).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('requests are symmetric in both directions', async () => {
  const { initiator, responder } = await connected();
  initiator.handle('eth_chainId', () => '0x1');
  responder.handle('eth_chainId', () => '0x89');
  expect(await initiator.select(['eth_chainId'])).toEqual([
    'eth_chainId', 'session_chunk', 'session_chunk_ready',
  ]);
  expect(await responder.select(['eth_chainId'])).toEqual([
    'eth_chainId', 'session_chunk', 'session_chunk_ready',
  ]);
  expect(await initiator.request('eth_chainId')).toBe('0x89');
  expect(await responder.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('supports an empty provider set and a signing-only peer', async () => {
  const { initiator, responder } = await connected();
  expect(await initiator.select([])).toEqual(['session_chunk', 'session_chunk_ready']);
  await expect(initiator.request('eth_call')).rejects.toThrow('not selected');

  responder.handle('personal_sign', () => '0xsigned');
  expect(await initiator.select(['personal_sign'])).toEqual([
    'personal_sign', 'session_chunk', 'session_chunk_ready',
  ]);
  expect(await initiator.request('personal_sign', ['0x00', '0x00'])).toBe('0xsigned');
  await expect(initiator.request('eth_call', [])).rejects.toThrow('not selected');
  await initiator.close();
  await responder.close();
});

test('unselected optional controls reply 4100 without closing the receiver', async () => {
  const { a, b, initiator, responder } = await connected();
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9, method: 'session_chunk', params: {},
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  const reply = JSON.parse(a.sent.at(-1)!) as { id: number; error?: { code: number } };
  expect(reply).toMatchObject({ id: 9, error: { code: 4100 } });
  // The untracked reply id closes the sender, matching existing dedupe rules.
  void initiator.close();
  void responder.close();
});

test('rejects unselected methods and delivers provider events', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  initiator.handle('eth_chainId', () => '0x1');
  let event: unknown;
  initiator.onEvent((value) => { event = value; });
  await responder.select(['session_event']);

  // Directional selection: responder has not selected eth_chainId outbound.
  await expect(responder.request('eth_chainId')).rejects.toThrow('not selected');
  // Initiator has not selected eth_chainId outbound either.
  await expect(initiator.request('eth_chainId')).rejects.toThrow('not selected');

  await responder.emit({ name: 'chainChanged', value: '0x2' });
  expect(event).toEqual({ name: 'chainChanged', value: '0x2' });
  await expect(responder.emit({
    name: 'accountsChanged', value: ['not-an-address'] as unknown as `0x${string}`[],
  })).rejects.toThrow('event is invalid');

  await initiator.close();
  await responder.close();
});

test('a handler returning undefined returns an internal error', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => undefined);
  await initiator.select(['eth_chainId']);
  await expect(initiator.request('eth_chainId')).rejects.toMatchObject({ code: -32603 });
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a handler returning undefined inside a batch returns an item error', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => undefined);
  await initiator.select(['eth_chainId', 'session_batch']);
  const results = await initiator.batch([{ id: 1, method: 'eth_chainId' }]);
  expect(results[0]).toMatchObject({ id: 1, error: { code: -32603 } });
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a non-serializable handler result returns an internal error', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => ({ big: 1n }));
  await initiator.select(['eth_chainId']);
  await expect(initiator.request('eth_chainId')).rejects.toMatchObject({ code: -32603 });
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a non-serializable batch result returns an item error', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => ({ big: 1n }));
  await initiator.select(['eth_chainId', 'session_batch']);
  const results = await initiator.batch([{ id: 1, method: 'eth_chainId' }]);
  expect(results[0]).toMatchObject({ id: 1, error: { code: -32603 } });
  expect(initiator.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('session_event rejects extra nested members and a message without data', async () => {
  const { initiator, responder } = await connected();
  await responder.select(['session_event']);
  expect(() => responder.emit({ name: 'connect', value: { chainId: '0x1', extra: true } } as never))
    .toThrow('event is invalid');
  expect(() => responder.emit({ name: 'message', value: { type: 't' } } as never))
    .toThrow('event is invalid');
  expect(responder.state.status).toBe('active');
  await responder.close();
});

test('invite and connect advertise only relay-admitted relays', async () => {
  const { a, b } = pair('wss://a.example', 'wss://b.example');
  const admitted = {
    a: ['wss://a.example/'],
    b: ['wss://a.example/', 'wss://b.example/'],
  };
  a.admittedRelays = (relays: readonly string[]) =>
    relays.filter((relay) => admitted.a.includes(relay));
  b.admittedRelays = (relays: readonly string[]) =>
    relays.filter((relay) => admitted.b.includes(relay));
  const inviter = new Session({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new Session({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  try {
    const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
    expect(new URL(invite).searchParams.getAll('relays')).toEqual(['wss://a.example/']);
    admitted.b = ['wss://b.example/'];
    await expect(consumer.accept(invite)).rejects.toThrow('no admitted relay');
  } finally {
    await inviter.close();
    await consumer.close();
  }
});

test('superseded reconnect resolves a concurrent waitForSession waiter', async () => {
  const { initiator, responder } = await connected();
  await initiator.select(['session_reconnect']);
  await responder.select(['session_reconnect']);
  const first = initiator.reconnect();
  const second = responder.reconnect();
  const waiter = initiator.waitForSession();
  const [r1, r2, w] = await Promise.allSettled([first, second, waiter]);
  expect(r1.status === 'fulfilled' || r2.status === 'fulfilled').toBe(true);
  expect(w.status).toBe('fulfilled');
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  expect(initiator.state.remotePubkey).toBe(responder.publicKey);
  expect(responder.state.remotePubkey).toBe(initiator.publicKey);
  await initiator.close();
  await responder.close();
});

test('remote session_close notifies peer onClose listeners once', async () => {
  const { initiator, responder } = await connected();
  let closedCount = 0;
  responder.onClose(() => { closedCount++; });
  await initiator.close();
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(responder.state.status).toBe('closed');
  expect(closedCount).toBe(1);
});
