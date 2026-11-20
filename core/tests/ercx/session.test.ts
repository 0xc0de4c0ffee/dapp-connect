import { expect, test } from 'bun:test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import {
  ERC_X_MAX_PADDING_BYTES, ErcXSession, createErcXConnectorUri, encodeBase64Url,
} from 'dapp-connect/ercx';

class Channel implements ConnectionChannel {
  publicKey: string;
  relays: string[];
  peer: Channel | undefined;
  handler: ((sender: string, payload: string) => void) | undefined;
  sent: string[] = [];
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
    const inviter = new ErcXSession({
      channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
      envelope, retention,
    });
    const consumer = new ErcXSession({
      channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    });
    const invite = await inviter.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('rejects invalid ERC-X timeout bounds', async () => {
  const { a } = pair();
  const base = {
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
  };
  expect(() => new ErcXSession({ ...base, connectTimeoutMs: 0 }))
    .toThrow('connect timeout');
  expect(() => new ErcXSession({ ...base, connectTimeoutMs: 1.5 }))
    .toThrow('connect timeout');
  expect(() => new ErcXSession({ ...base, requestTimeoutMs: -1 }))
    .toThrow('request timeout');
  expect(() => new ErcXSession({ ...base, requestTimeoutMs: Number.NaN }))
    .toThrow('request timeout');
  const session = new ErcXSession(base);
  await expect(session.waitForSession(0)).rejects.toThrow('session timeout');
});

async function connected() {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'web3',
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  return { a, b, initiator, responder };
}

test('ERC-X session connects through the relay intersection', async () => {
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

test('ERC-X rejects NIP-46 payloads on the shared direct kind', async () => {
  const { a, b, initiator, responder } = await connected();
  await responder.close();
  // A standard NIP-46 request uses a string id; ERC-X requires a safe integer.
  a.handler?.(b.publicKey, JSON.stringify({ id: 'nip46-1', method: 'connect', params: [] }));
  await Bun.sleep(0);
  expect(initiator.state.status).toBe('closed');
  await initiator.close();
});

test('ERC-X selection is directional and application requests stay correlated', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  responder.handle('eth_blockNumber', () => '0x10');
  const selected = await initiator.select(['eth_chainId', 'eth_blockNumber', 'session_batch']);
  expect(selected).toEqual(['eth_blockNumber', 'eth_chainId', 'session_batch']);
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

test('ERC-X batch rejects control, wallet batch, and state-changing items', async () => {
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

test('ERC-X ignores responses from an unbound sender', async () => {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'web3',
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('ERC-X closes on malformed envelope from the bound peer', async () => {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'web3',
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  a.handler?.(b.publicKey, 'not-json');
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('closed');
  void responder.close();
});

test('ERC-X reconnect rotates the transport key and preserves selection', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => '0x1');
  await initiator.select(['eth_chainId', 'session_reconnect']);
  const oldKey = initiator.publicKey;
  const state = await initiator.reconnect();
  expect(state.status).toBe('active');
  expect(state.localPubkey).not.toBe(oldKey);
  expect(initiator.selectedOutbound).toEqual(['eth_chainId', 'session_reconnect']);
  expect(await initiator.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('ERC-X reconnect can move the session to a different relay set', async () => {
  const relays = ['wss://a.example', 'wss://b.example'];
  const a = new Channel(generateSecretKey(), relays);
  const b = new Channel(generateSecretKey(), relays);
  a.peer = b;
  b.peer = a;
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'web3',
  });
  responder.handle('eth_chainId', () => '0x1');
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('ERC-X closes an idle active session after the configured timeout', async () => {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    idleTimeoutMs: 30,
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  await Bun.sleep(120);
  expect(initiator.state.status).toBe('closed');
  await responder.close();
});

test('ERC-X session profile must match the URI scheme', async () => {
  const { a, b } = pair();
  const web3 = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  await expect(web3.createInvite({ scheme: 'whisper', authority: 'app.eth' }))
    .rejects.toThrow('scheme');

  const whisper = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays, profile: 'whisper',
  });
  const invite = await whisper.createInvite({ scheme: 'whisper', authority: 'app.eth' });
  await expect(web3.accept(invite)).rejects.toThrow('scheme');
  await whisper.close();
  await web3.close();
});

test('dapp invites pair under their own profile without reinterpreting legacy web3', async () => {
  const { a, b } = pair();
  for (const channel of [a, b]) {
    Object.assign(channel, { setEnvelope() {} });
  }
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', envelope: 'nip44',
  });
  const consumer = new ErcXSession({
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

  const { a: old } = pair();
  const legacy = new ErcXSession({
    channel: old, publicKey: old.publicKey, role: 'dapp', relays: old.relays,
  });
  await expect(legacy.accept(invite)).rejects.toThrow('scheme');
  await legacy.close();
});

test('dapp pairing does not activate without the invite-envelope ping reply', async () => {
  const { a, b } = pair();
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'dapp', connectTimeoutMs: 100,
  });
  const consumer = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'dapp', connectTimeoutMs: 100,
  });
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const originalSend = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method === 'session_ping') return;
    await originalSend(recipient, payload);
  };
  const waiting = inviter.waitForSession(150);
  const waitFailure = expect(waiting).rejects.toThrow(/connect failed|timed out/);
  const accepting = consumer.accept(invite);
  await expect(accepting).rejects.toThrow('timed out');
  await waitFailure;
  expect(inviter.state.status).toBe('idle');
  expect(consumer.state.status).toBe('idle');
  await inviter.close();
  await consumer.close();
});

test('unconfirmed draft invitation expires without a waitForSession caller', async () => {
  const { a, b } = pair();
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'signer', relays: a.relays,
    profile: 'whisper', connectTimeoutMs: 60,
  });
  const consumer = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'dapp', relays: b.relays,
    profile: 'whisper', connectTimeoutMs: 60,
  });
  const send = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method !== 'session_ping') {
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
  const wallet = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'signer', relays: a.relays,
    profile: 'whisper',
  });
  const dapp = new ErcXSession({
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
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'dapp',
  });
  let releasePublish!: () => void;
  const publishAck = new Promise<void>((resolve) => { releasePublish = resolve; });
  let pingSent!: () => void;
  const earlyPing = new Promise<void>((resolve) => { pingSent = resolve; });
  const sendAccept = a.send.bind(a);
  a.send = async (recipient, payload) => {
    await sendAccept(recipient, payload);
    if (!Object.hasOwn(JSON.parse(payload), 'method')) await publishAck;
  };
  const sendPing = b.send.bind(b);
  b.send = async (recipient, payload) => {
    if ((JSON.parse(payload) as { method?: string }).method === 'session_ping') pingSent();
    await sendPing(recipient, payload);
  };
  const invite = await inviter.createInvite({ scheme: 'dapp', authority: 'app.eth' });
  const accepting = consumer.accept(invite);
  const active = inviter.waitForSession();
  try {
    await earlyPing;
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
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new ErcXSession({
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

test('dapp pairing rejects an Accept relay outside the invitation before ping', async () => {  const { a, b } = pair();
  const inviter = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'dapp',
  });
  const consumer = new ErcXSession({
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
    (JSON.parse(payload) as { method?: string }).method === 'session_ping')).toBe(false);
  expect(consumer.state.status).toBe('idle');
  await inviter.close();
  await consumer.close();
});

test('ERC-X rotates the transport key after a failed attempt', async () => {
  const { a } = pair();
  const session = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const key = session.publicKey;
  await expect(session.createInvite({
    scheme: 'web3', authority: 'app.eth', envelope: 'nip44',
  })).rejects.toThrow('not supported');
  expect(session.publicKey).not.toBe(key);
  expect(session.state.localPubkey).toBe(session.publicKey);
});

test('ERC-X validates application origins at the session boundary', () => {
  const { a } = pair();
  expect(() => new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    origin: 'http://app.example',
  })).toThrow('origin');
  expect(() => new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    origin: 'https://app.example/path',
  })).toThrow('origin');
});

test('ERC-X createInvite derives the connection chain from the authority suffix', async () => {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays, profile: 'web3',
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays, profile: 'web3',
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth:137' });
  const accepting = responder.accept(invite);
  await initiator.waitForSession();
  await accepting;
  expect(initiator.state.chainId).toBe(137);
  expect(responder.state.chainId).toBe(137);
  await initiator.close();
  await responder.close();
});

test('ERC-X padding byte count stays within the encoded field limit', () => {
  const { a } = pair();
  expect(encodeBase64Url(new Uint8Array(ERC_X_MAX_PADDING_BYTES))).toHaveLength(4_096);
  expect(() => new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    paddingBytes: 3_072,
  })).not.toThrow();
  expect(() => new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    paddingBytes: 3_073,
  })).toThrow('padding');
});

test('ERC-X optional padding is ignored but present on the wire', async () => {
  const { a, b } = pair();
  const initiator = new ErcXSession({
    channel: a, publicKey: a.publicKey, role: 'dapp', relays: a.relays,
    profile: 'web3', paddingBytes: 16,
  });
  const responder = new ErcXSession({
    channel: b, publicKey: b.publicKey, role: 'wallet', relays: b.relays,
    profile: 'web3', paddingBytes: 16,
  });
  const invite = await initiator.createInvite({ scheme: 'web3', authority: 'app.eth' });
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

test('ERC-X requests are symmetric in both directions', async () => {
  const { initiator, responder } = await connected();
  initiator.handle('eth_chainId', () => '0x1');
  responder.handle('eth_chainId', () => '0x89');
  expect(await initiator.select(['eth_chainId'])).toEqual(['eth_chainId']);
  expect(await responder.select(['eth_chainId'])).toEqual(['eth_chainId']);
  expect(await initiator.request('eth_chainId')).toBe('0x89');
  expect(await responder.request('eth_chainId')).toBe('0x1');
  await initiator.close();
  await responder.close();
});

test('ERC-X supports an empty provider set and a signing-only peer', async () => {
  const { initiator, responder } = await connected();
  expect(await initiator.select([])).toEqual([]);
  await expect(initiator.request('eth_call')).rejects.toThrow('not selected');

  responder.handle('personal_sign', () => '0xsigned');
  expect(await initiator.select(['personal_sign'])).toEqual(['personal_sign']);
  expect(await initiator.request('personal_sign', ['0x00', '0x00'])).toBe('0xsigned');
  await expect(initiator.request('eth_call', [])).rejects.toThrow('not selected');
  await initiator.close();
  await responder.close();
});

test('ERC-X unselected optional controls reply 4100 without closing the receiver', async () => {
  const { a, b, initiator, responder } = await connected();
  a.handler?.(b.publicKey, JSON.stringify({
    id: 9, method: 'session_payload_part', params: {
      transfer: 'f'.repeat(64), index: 0, count: 1, sha256: 'f'.repeat(64), data: 'YQ',
    },
  }));
  await Bun.sleep(5);
  expect(initiator.state.status).toBe('active');
  const reply = JSON.parse(a.sent.at(-1)!) as { id: number; error?: { code: number } };
  expect(reply).toMatchObject({ id: 9, error: { code: 4100 } });
  // The untracked reply id closes the sender, matching existing dedupe rules.
  void initiator.close();
  void responder.close();
});

test('ERC-X payload parts reassemble an oversized request after selection', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_call', (params) => ({ echo: (params as unknown[])[0] }));
  await initiator.select(['eth_call', 'session_payload_part', 'session_payload_commit']);
  const big = `0x${'ab'.repeat(4_000)}`;
  expect(await initiator.requestLarge('eth_call', [big])).toEqual({ echo: big });
  await initiator.close();
  await responder.close();
});

test('ERC-X rejects unselected methods and delivers provider events', async () => {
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
    name: 'accountsChanged', value: ['not-an-address'],
  })).rejects.toThrow('event is invalid');

  await initiator.close();
  await responder.close();
});

test('a handler returning undefined replies null and keeps the session active', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => undefined);
  await initiator.select(['eth_chainId']);
  expect(await initiator.request('eth_chainId')).toBeNull();
  expect(initiator.state.status).toBe('active');
  expect(responder.state.status).toBe('active');
  await initiator.close();
  await responder.close();
});

test('a handler returning undefined inside a batch replies null', async () => {
  const { initiator, responder } = await connected();
  responder.handle('eth_chainId', () => undefined);
  await initiator.select(['eth_chainId', 'session_batch']);
  expect(await initiator.batch([{ id: 1, method: 'eth_chainId' }]))
    .toEqual([{ id: 1, result: null }]);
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

test('session_event rejects extra nested members and a message without data', async () => {
  const { initiator, responder } = await connected();
  await responder.select(['session_event']);
  expect(() => responder.emit({ name: 'connect', value: { chainId: '0x1', extra: true } } as never))
    .toThrow('ERC-X event is invalid');
  expect(() => responder.emit({ name: 'message', value: { type: 't' } } as never))
    .toThrow('ERC-X event is invalid');
  expect(responder.state.status).toBe('active');
  await responder.close();
});
