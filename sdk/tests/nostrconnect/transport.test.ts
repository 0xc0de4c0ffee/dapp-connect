import { expect, jest, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';
import { DebugRecorder } from 'dapp-connect/shared';
import { RelayPool } from 'dapp-connect/pool';
import { capturePool } from '../support/pool.ts';

test('validates and normalizes transport relay lists', () => {
  expect(() => new NostrConnection({ relays: [] })).toThrow('Relays are invalid');
  expect(() => new NostrConnection({ relays: ['https://relay.example'] })).toThrow('ws://');
  const transport = new NostrConnection({ relays: ['wss://relay.example'] });
  expect(transport.relays).toEqual(['wss://relay.example/']);
  transport.close();
});

test('closing transport settles readiness and disposes subscriptions once', async () => {
  let closed = 0;
  const pool = {
    subscribeMany: () => ({ close: () => { closed++; } }),
  } as unknown as SimplePool;
  const transport = new NostrConnection({
    relays: ['wss://relay.example'], pool,
  });
  const unsubscribe = transport.subscribe(() => {});
  const ready = transport.ready();
  transport.close();
  await ready;
  expect(closed).toBe(1);
  unsubscribe();
  expect(closed).toBe(1);
});

test('sends direct NIP-46 events and supports partial relay success', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const captured: { event?: any; filter?: any } = {};
  const transport = new NostrConnection({
    secretKey: senderKey, relays: ['wss://relay.example', 'wss://backup.example'], pool: capturePool(captured, { failRelay: 'wss://relay.example/' }),
    debug: () => {},
  });
  await transport.send(getPublicKey(recipientKey), JSON.stringify({ id: '1', result: 'pong' }));
  expect(captured.event.kind).toBe(24_133);
  expect(captured.event.pubkey).toBe(getPublicKey(senderKey));
  const key = nip44.v2.utils.getConversationKey(recipientKey, captured.event.pubkey);
  expect(nip44.v2.decrypt(captured.event.content, key)).toBe('{"id":"1","result":"pong"}');
  const diagnostics = transport.diagnostics();
  expect(diagnostics.map(({ relay, publishes, failures }) => ({ relay, publishes, failures }))).toEqual([
    { relay: 'wss://relay.example/', publishes: 1, failures: 1 },
    { relay: 'wss://backup.example/', publishes: 1, failures: 0 },
  ]);
  expect(diagnostics[0]!.lastError).toBe('one relay unavailable');
  expect(diagnostics[1]!.lastSuccessAt).toBeNumber();
  transport.subscribe(() => {});
  expect(captured.filter).toEqual({ kinds: [24_133], '#p': [getPublicKey(senderKey)], limit: 0 });
});

test('records bounded errors when every relay rejects', async () => {
  const plaintext = '{"secret":"do not expose"}';
  let eventContent = '';
  const rejecting = {
    publish: (relays: string[], event: { id: string; content: string }) => {
      eventContent = event.content;
      return relays.map(() => Promise.reject(
        new Error(`${plaintext}:${event.id}:${event.content}:${'x'.repeat(300)}`),
      ));
    },
    subscribeMany: () => ({ close: () => {} }),
  } as unknown as SimplePool;
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://a.example', 'wss://b.example'], pool: rejecting,
    debug: () => {},
  });
  await expect(transport.send(getPublicKey(generateSecretKey()), plaintext)).rejects.toBeInstanceOf(AggregateError);
  const diagnostics = transport.diagnostics();
  expect(diagnostics.every((item) => item.publishes === 1 && item.failures === 1)).toBe(true);
  expect(diagnostics.every((item) => item.lastError!.length <= 256 &&
    !item.lastError!.includes(plaintext) && !item.lastError!.includes(eventContent))).toBe(true);
});

test('debug transport events are opt-in and redact message contents', async () => {
  const recorder = new DebugRecorder();
  const plaintext = '{"secret":"never log this"}';
  const transport = new NostrConnection({
    secretKey: generateSecretKey(),
    relays: ['wss://relay.example'],
    pool: capturePool({}),
    debug: recorder.handler,
  });
  await transport.send(getPublicKey(generateSecretKey()), plaintext);
  transport.close();
  const events = recorder.snapshot();
  expect(events.some((event) => event.action === 'publish_started')).toBe(true);
  expect(events.some((event) => event.action === 'publish_succeeded')).toBe(true);
  expect(events.at(-1)?.action).toBe('closed');
  expect(JSON.stringify(events)).not.toContain(plaintext);
  expect(JSON.stringify(events)).not.toContain('never log this');
});

test('diagnostic snapshots are immutable and removed relays are cleaned up', async () => {
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://a.example'], pool: capturePool({}),
    debug: () => {},
  });
  await transport.send(getPublicKey(generateSecretKey()), '{"id":"1"}');
  const snapshot = transport.diagnostics();
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot[0])).toBe(true);
  transport.setRelays(['wss://b.example']);
  expect(transport.diagnostics()).toEqual([]);
  expect(snapshot[0]!.relay).toBe('wss://a.example/');
  await transport.send(getPublicKey(generateSecretKey()), '{"id":"2"}');
  expect(transport.diagnostics()).toHaveLength(1);
  transport.close();
  expect(transport.diagnostics()).toEqual([]);
});

test('does not retain relay diagnostics when debug is disabled', async () => {
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
  });
  await transport.send(getPublicKey(generateSecretKey()), '{"id":"1"}');
  expect(transport.diagnostics()).toEqual([]);
  transport.close();
});

test('NIP-11 relay limits reject oversized sends before publishing', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
    limitation: { max_content_length: 128 },
  }), { status: 200 }))) as unknown as typeof fetch;
  let publishes = 0;
  const limited = {
    publish: () => { publishes++; return []; },
    subscribeMany: () => ({ close: () => {} }),
  } as unknown as SimplePool;
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: limited,
    relayInfo: true,
  });
  try {
    await transport.ready();
    await expect(transport.send(getPublicKey(generateSecretKey()), 'x'.repeat(512)))
      .rejects.toThrow('relay limits');
    expect(publishes).toBe(0);
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('NIP-11 limits are refreshed when relays change', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => Promise.resolve(new Response(JSON.stringify({
    limitation: String(input).includes('strict.example')
      ? { max_content_length: 64 }
      : { max_content_length: 65_536 },
  }), { status: 200 }))) as unknown as typeof fetch;
  let publishes = 0;
  const capturing = {
    publish: (relays: string[]) => {
      publishes++;
      return relays.map(() => Promise.resolve('accepted'));
    },
    subscribeMany: () => ({ close: () => {} }),
  } as unknown as SimplePool;
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://loose.example'],
    pool: capturing, relayInfo: true,
  });
  try {
    await transport.ready();
    transport.setRelays(['wss://strict.example']);
    await expect(transport.send(getPublicKey(generateSecretKey()), 'x'.repeat(512)))
      .rejects.toThrow('relay limits');
    expect(publishes).toBe(0);
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('application auth signer signs NIP-42 challenges with an account key', async () => {
  const accountKey = generateSecretKey();
  let authPubkey: string | undefined;
  let authDone: Promise<void> = Promise.resolve();
  const capturing = {
    publish: (relays: string[], _event: unknown, params: { onauth: Function }) => {
      authDone = params.onauth({
        kind: 22_242, created_at: Math.floor(Date.now() / 1_000), tags: [], content: '',
      }).then((event: { pubkey: string }) => { authPubkey = event.pubkey; });
      return relays.map(() => authDone.then(() => 'accepted'));
    },
    subscribeMany: () => ({ close: () => {} }),
  } as unknown as SimplePool;
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturing,
    authSigner: (template) => finalizeEvent(template, accountKey),
  });
  try {
    await transport.send(getPublicKey(generateSecretKey()), '{"id":"1"}');
    await authDone;
    expect(authPubkey).toBe(getPublicKey(accountKey));
  } finally {
    transport.close();
  }
});

test('auth signer connections get private relay pool scopes', () => {
  class CapturingPool extends RelayPool {
    readonly keys: string[] = [];
    override poolFor(key: string): SimplePool {
      this.keys.push(key);
      return super.poolFor(key);
    }
  }
  const key = generateSecretKey();
  const accountKey = generateSecretKey();
  const pool = new CapturingPool();
  const a = new NostrConnection({
    secretKey: key, relays: ['wss://relay.example'], pool,
    authSigner: (template) => finalizeEvent(template, accountKey),
  });
  const b = new NostrConnection({
    secretKey: key, relays: ['wss://relay.example'], pool,
    authSigner: (template) => finalizeEvent(template, accountKey),
  });
  expect(pool.keys).toHaveLength(2);
  expect(pool.keys[0]).not.toBe(pool.keys[1]);
  a.close();
  b.close();
  pool.close();

  const shared = new CapturingPool();
  const c = new NostrConnection({ secretKey: key, relays: ['wss://relay.example'], pool: shared });
  const d = new NostrConnection({ secretKey: key, relays: ['wss://relay.example'], pool: shared });
  expect(shared.keys).toHaveLength(2);
  expect(shared.keys[0]).toBe(shared.keys[1]);
  c.close();
  d.close();
  shared.close();
});

test('direct NIP-46 mode remains available for peers without NIP-59', async () => {
  const senderKey = generateSecretKey();
  const captured: { event?: any; filter?: any } = {};
  const transport = new NostrConnection({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(captured),
  });
  await transport.send(getPublicKey(generateSecretKey()), '{"id":"1","method":"ping","params":[]}');
  expect(captured.event.kind).toBe(24_133);
  transport.subscribe(() => {});
  expect(captured.filter.limit).toBe(0);
});


test('ignores NIP-40 expired inbound events', () => {
  const senderKey = generateSecretKey();
  const captured: { params?: any } = {};
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(captured),
  });
  let received = false;
  transport.subscribe(() => { received = true; });
  const now = Math.floor(Date.now() / 1_000);
  const event = finalizeEvent({
    kind: 24_133, created_at: now, content: 'ignored',
    tags: [['p', transport.publicKey], ['expiration', String(now - 1)]],
  }, senderKey);
  captured.params.onevent(event);
  expect(received).toBe(false);
});

test('ignores events with more than one recipient p tag', () => {
  const senderKey = generateSecretKey();
  const captured: { params?: any } = {};
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(captured),
  });
  let received = false;
  transport.subscribe(() => { received = true; });
  const key = nip44.v2.utils.getConversationKey(senderKey, transport.publicKey);
  const event = finalizeEvent({
    kind: 24_133, created_at: Math.floor(Date.now() / 1_000),
    tags: [['p', transport.publicKey], ['p', getPublicKey(generateSecretKey())]],
    content: nip44.v2.encrypt('{"id":"1","result":"pong"}', key),
  }, senderKey);
  captured.params.onevent(event);
  expect(received).toBe(false);
  transport.close();
});

test('restoring a relay cancels its stale delayed cleanup', () => {
  const close = jest.spyOn(SimplePool.prototype, 'close').mockImplementation(() => {});
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://a.example'],
  });
  jest.useFakeTimers();
  try {
    transport.setRelays(['wss://b.example']);
    transport.setRelays(['wss://a.example']);
    jest.advanceTimersByTime(5_000);
    expect(close).toHaveBeenCalledWith(['wss://b.example/']);
    expect(close).not.toHaveBeenCalledWith(['wss://a.example/']);
    transport.close();
    expect(close).toHaveBeenCalledWith(['wss://a.example/']);
  } finally {
    jest.useRealTimers();
    close.mockRestore();
  }
});

test('readiness settles after subscription EOSE', async () => {
  const captured: { params?: any } = {};
  const transport = new NostrConnection({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(captured),
  });
  transport.subscribe(() => {});
  let ready = false;
  const waiting = transport.ready().then(() => { ready = true; });
  await Bun.sleep(5);
  expect(ready).toBe(false);
  captured.params.oneose();
  await waiting;
  expect(ready).toBe(true);
});
