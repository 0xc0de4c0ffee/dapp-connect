import { expect, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { Relay } from 'nostr-tools/relay';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';
import { WalletConnectRelayClient } from '../../../tests/relay/walletconnect/client.ts';
import { startWalletConnectRelay } from '../../../tests/relay/walletconnect/relay.ts';

test('local Nostr relay stores and streams matching events', async () => {
  const relay = startNostrRelay({ port: 0 });
  const socket = await Relay.connect(relay.url);
  try {
    const key = generateSecretKey();
    const event = finalizeEvent({ kind: 1, created_at: Math.floor(Date.now() / 1_000), tags: [], content: 'relay-test' }, key);
    const received = new Promise((resolve) => {
      const subscription = socket.subscribe([{ kinds: [1], authors: [getPublicKey(key)] }], {
        onevent: (value) => {
          subscription.close();
          resolve(value);
        },
      });
    });
    await socket.publish(event);
    expect(await received).toMatchObject({ id: event.id, content: 'relay-test' });
    expect(relay.stats()).toMatchObject({ events: 1, accepted: 1, rejected: 0 });
  } finally {
    socket.close();
    relay.close();
  }
});

test('local Nostr relay honors limit:0 as live-only', async () => {
  const relay = startNostrRelay({ port: 0 });
  const socket = await Relay.connect(relay.url);
  try {
    const key = generateSecretKey();
    const event = finalizeEvent({ kind: 1, created_at: Math.floor(Date.now() / 1_000), tags: [], content: 'stored' }, key);
    await socket.publish(event);
    let replayed = false;
    const subscription = socket.subscribe([{ kinds: [1], limit: 0 }], {
      onevent: () => { replayed = true; },
    });
    await Bun.sleep(50);
    subscription.close();
    expect(replayed).toBe(false);
  } finally {
    socket.close();
    relay.close();
  }
});

test('local Nostr relay never stores ephemeral events', async () => {
  const relay = startNostrRelay({ port: 0 });
  const socket = await Relay.connect(relay.url);
  try {
    const key = generateSecretKey();
    const event = finalizeEvent({
      kind: 21_059, created_at: Math.floor(Date.now() / 1_000), tags: [], content: 'ephemeral',
    }, key);
    const delivered = new Promise((resolve) => {
      const subscription = socket.subscribe([{ kinds: [21_059], limit: 0 }], {
        onevent: (value) => {
          subscription.close();
          resolve(value);
        },
      });
    });
    await socket.publish(event);
    expect(await delivered).toMatchObject({ id: event.id });
    expect(relay.stats()).toMatchObject({ events: 0, accepted: 1, rejected: 0 });

    let replayed = false;
    const replay = socket.subscribe([{ kinds: [21_059], limit: 10 }], {
      onevent: () => { replayed = true; },
    });
    await Bun.sleep(50);
    replay.close();
    expect(replayed).toBe(false);
  } finally {
    socket.close();
    relay.close();
  }
});

test('local Nostr relay enforces NIP-40 expiration', async () => {
  const relay = startNostrRelay({ port: 0 });
  const socket = await Relay.connect(relay.url);
  try {
    const key = generateSecretKey();
    const now = Math.floor(Date.now() / 1_000);
    const expired = finalizeEvent({
      kind: 1, created_at: now, tags: [['expiration', String(now - 1)]], content: 'expired',
    }, key);
    await expect(socket.publish(expired)).rejects.toThrow();

    const expiring = finalizeEvent({
      kind: 1, created_at: now, tags: [['expiration', String(now + 3)]], content: 'expiring',
    }, key);
    await socket.publish(expiring);
    await Bun.sleep(3_100);
    let replayed = false;
    const subscription = socket.subscribe([{ kinds: [1], limit: 10 }], {
      onevent: () => { replayed = true; },
    });
    await Bun.sleep(50);
    subscription.close();
    expect(replayed).toBe(false);
    expect(relay.stats()).toMatchObject({ events: 0, accepted: 1, rejected: 1, purged: 1 });
  } finally {
    socket.close();
    relay.close();
  }
});

test('local Nostr relay handles protocol errors, COUNT, AUTH, and CLOSE', async () => {
  const relay = startNostrRelay({ port: 0 });
  const socket = new WebSocket(relay.url);
  const messages: unknown[][] = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('socket failed')), { once: true });
  });
  try {
    socket.send('not-json');
    await Bun.sleep(20);
    expect(messages.at(-1)).toMatchObject(['NOTICE', 'invalid JSON']);

    socket.send(JSON.stringify(['AUTH', { id: 'bad', kind: 1 }]));
    await Bun.sleep(20);
    expect(messages.at(-1)!.slice(0, 3)).toEqual(['OK', 'bad', false]);

    socket.send(JSON.stringify(['COUNT', 'count', {}]));
    await Bun.sleep(20);
    expect(messages.at(-1)).toMatchObject(['COUNT', 'count', { count: 0 }]);

    socket.send(JSON.stringify(['REQ', 'sub', {}]));
    await Bun.sleep(20);
    expect(messages.at(-1)).toMatchObject(['EOSE', 'sub']);
    socket.send(JSON.stringify(['CLOSE', 'sub']));
    socket.send(JSON.stringify(['UNKNOWN']));
    await Bun.sleep(20);
    expect(messages.at(-1)).toMatchObject(['NOTICE', 'unsupported message: UNKNOWN']);
  } finally {
    socket.close();
    relay.close();
  }
});

test('local WalletConnect relay supports batches, mailboxes, and unsubscribe', async () => {
  const relay = startWalletConnectRelay({ port: 0 });
  const topic = 'b'.repeat(64);
  const client = await WalletConnectRelayClient.connect({ url: relay.url });
  try {
    expect(await client.request('irn_batchPublish', {
      messages: [
        { topic, message: 'one', tag: 1108 },
        { topic, message: 'two', tag: 1108 },
      ],
    })).toBe(true);
    const fetched = await client.fetchMessages(topic);
    expect(fetched.messages.map((item) => item.message)).toEqual(['one', 'two']);
    expect(fetched.hasMore).toBe(false);

    const [subscription] = await client.request<string[]>('irn_batchSubscribe', { topics: [topic] });
    expect(await client.request('irn_batchUnsubscribe', {
      subscriptions: [{ id: subscription, topic }],
    })).toBe(true);
    await expect(client.request('irn_subscribe', { topic: 'bad' })).rejects.toThrow('topic');
    await expect(client.request('unknown_method', {})).rejects.toThrow('Method not found');
    expect(relay.stats()).toMatchObject({ topics: 0, published: 2, messages: 0 });
  } finally {
    client.close();
    relay.close();
  }
});

test('local WalletConnect relay routes opaque topic messages and mailboxes', async () => {
  const relay = startWalletConnectRelay({ port: 0 });
  const topic = 'a'.repeat(64);
  let resolveMessage!: (value: string) => void;
  const received = new Promise<string>((resolve) => { resolveMessage = resolve; });
  const subscriber = await WalletConnectRelayClient.connect({
    url: relay.url,
    onSubscription: (subscription) => resolveMessage(subscription.data.message),
  });
  const publisher = await WalletConnectRelayClient.connect({ url: relay.url });
  try {
    await subscriber.subscribe(topic);
    await publisher.publish(topic, 'opaque-wc-message');
    expect(await received).toBe('opaque-wc-message');
    expect(relay.stats()).toMatchObject({ topics: 1, published: 1, sockets: 2 });
  } finally {
    subscriber.close();
    publisher.close();
    relay.close();
  }
});
