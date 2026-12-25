import { expect, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, nip44 } from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import { Transport } from 'dapp-connect/ercx';
import { RelayPool } from 'dapp-connect/pool';
import { outerExpiration } from '../../src/wire/envelope.ts';
import { capturePool } from '../support/pool.ts';

/** Stored mode requires NIP-11 NIP-40 evidence from every target relay. */
const nip40RelayInfo = {
  fetch: (async () => new Response(
    JSON.stringify({ supported_nips: [1, 40, 59] }), { status: 200 },
  )) as unknown as typeof fetch,
};

test('transport uses ephemeral NIP-59 wrapper and encrypted rumor', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const captured: { event?: any } = {};
  const transport = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(captured),
  });
  await transport.send(getPublicKey(recipientKey), '{"id":1,"method":"session_ping","params":{}}');
  const event = captured.event;
  expect(event.kind).toBe(21_059);
  expect(event.tags).toEqual([['p', getPublicKey(recipientKey)]]);
  expect(event.pubkey).not.toBe(getPublicKey(senderKey));
  expect(event.content).not.toContain('session_ping');

  const wrapperKey = nip44.v2.utils.getConversationKey(recipientKey, event.pubkey);
  const seal = JSON.parse(nip44.v2.decrypt(event.content, wrapperKey));
  expect(seal.kind).toBe(13);
  expect(seal.pubkey).toBe(getPublicKey(senderKey));
  expect(seal.tags).toEqual([]);
  const rumorKey = nip44.v2.utils.getConversationKey(recipientKey, seal.pubkey);
  const rumor = JSON.parse(nip44.v2.decrypt(seal.content, rumorKey));
  expect(rumor.kind).toBe(24_133);
  expect(rumor.pubkey).toBe(getPublicKey(senderKey));
  expect(rumor.content).toBe('{"id":1,"method":"session_ping","params":{}}');
  expect(rumor.tags).toHaveLength(1);
  expect(rumor.tags[0][0]).toBe('expiration');
  expect(Number(rumor.tags[0][1])).toBeGreaterThan(rumor.created_at);
  const twoDays = 2 * 24 * 60 * 60;
  expect(event.created_at).toBeLessThan(rumor.created_at);
  expect(event.created_at).toBeGreaterThanOrEqual(rumor.created_at - 60);
  expect(seal.created_at).toBeLessThan(rumor.created_at);
  expect(seal.created_at).toBeGreaterThanOrEqual(rumor.created_at - twoDays);
  transport.close();
});

test('treats the NIP-11 created_at lower limit as an absolute timestamp', async () => {
  const now = Math.floor(Date.now() / 1_000);
  const recipientKey = generateSecretKey();
  const captured: { event?: any } = {};
  const sender = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool(captured),
    relayInfo: {
      fetch: (() => Promise.resolve(new Response(JSON.stringify({
        limitation: { created_at_lower_limit: now - 10 },
      }), { status: 200 }))) as unknown as typeof fetch,
    },
  });
  try {
    await sender.ready();
    await sender.send(getPublicKey(recipientKey), 'hello');
    const event = captured.event;
    expect(event.created_at).toBeGreaterThanOrEqual(now - 10);
    const wrapperKey = nip44.v2.utils.getConversationKey(recipientKey, event.pubkey);
    const seal = JSON.parse(nip44.v2.decrypt(event.content, wrapperKey));
    expect(seal.created_at).toBeGreaterThanOrEqual(now - 10);
  } finally {
    sender.close();
  }
});

test('refuses to publish before a relay NIP-11 lower timestamp', async () => {
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool({}),
    relayInfo: {
      fetch: (() => Promise.resolve(new Response(JSON.stringify({
        limitation: { created_at_lower_limit: Math.floor(Date.now() / 1_000) + 3_600 },
      }), { status: 200 }))) as unknown as typeof fetch,
    },
  });
  try {
    await transport.ready();
    await expect(transport.send(getPublicKey(generateSecretKey()), 'hello'))
      .rejects.toThrow('current timestamp');
  } finally {
    transport.close();
  }
});

test('transport receives valid events and filters by recipient', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
  });
  await sender.send(getPublicKey(recipientKey), 'hello');

  const received: { filter?: any; params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: Array<[string, string]> = [];
  recipient.subscribe((pubkey, plaintext) => messages.push([pubkey, plaintext]));
  expect(received.filter).toEqual({
    kinds: [21_059], '#p': [getPublicKey(recipientKey)], limit: 0,
  });
  received.params.onevent(sent.event);
  received.params.onevent(sent.event);
  expect(messages).toEqual([[getPublicKey(senderKey), 'hello']]);

  received.params.onevent({ ...sent.event, sig: '0'.repeat(128) });
  expect(messages).toHaveLength(1);

  const wrapperKey = nip44.v2.utils.getConversationKey(senderKey, getPublicKey(recipientKey));
  const sealJson = nip44.v2.decrypt(
    sent.event.content,
    nip44.v2.utils.getConversationKey(recipientKey, sent.event.pubkey),
  );
  const rewrap = (createdAt: number) => finalizeEvent({
    kind: 21_059,
    created_at: createdAt,
    tags: [['p', getPublicKey(recipientKey)]],
    content: nip44.v2.encrypt(sealJson, wrapperKey),
  }, senderKey);
  const now = Math.floor(Date.now() / 1000);
  received.params.onevent(rewrap(now + 3_600));
  received.params.onevent(rewrap(now - 2 * 24 * 60 * 60 - 3_600));
  expect(messages).toHaveLength(1);

  sender.close();
  recipient.close();
});

test('rejects outer tags with extra values in either envelope', () => {
  const now = Math.floor(Date.now() / 1_000);
  const recipient = getPublicKey(generateSecretKey());
  for (const [envelope, retention] of [['nip44', 0], ['nip59', 0], ['nip59', 60]] as const) {
    const tags = retention
      ? [['p', recipient], ['expiration', String(now + retention)]]
      : [['p', recipient]];
    const event = { created_at: now, tags } as Parameters<typeof outerExpiration>[0];
    expect(outerExpiration(event, recipient, envelope, retention, now)).not.toBeNull();
    expect(outerExpiration({
      ...event, tags: [['p', recipient, 'extra'], ...tags.slice(1)],
    }, recipient, envelope, retention, now)).toBeNull();
    if (retention) {
      expect(outerExpiration({
        ...event, tags: [tags[0]!, ['expiration', String(now + retention), 'extra']],
      }, recipient, envelope, retention, now)).toBeNull();
    }
  }
});

test('readiness fails when relays close before EOSE', async () => {
  const streams: Array<{ params?: any }> = [];
  const closedPool = {
    publish: () => [Promise.resolve('accepted')],
    subscribeMany: (_relays: string[], _filter: any, params: any) => {
      streams.push({ params });
      queueMicrotask(() => params.onclose([{ url: 'wss://relay.example', reason: 'unsupported' }]));
      return { close: () => {} };
    },
  } as unknown as SimplePool;
  const failed = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: closedPool,
  });
  const unsubscribe = failed.subscribe(() => {});
  await expect(failed.ready()).rejects.toThrow('closed before readiness');
  unsubscribe();
  failed.close();

  const readyPool = {
    publish: () => [Promise.resolve('accepted')],
    subscribeMany: (_relays: string[], _filter: any, params: any) => {
      streams.push({ params });
      queueMicrotask(() => params.oneose());
      return { close: () => {} };
    },
  } as unknown as SimplePool;
  const ready = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: readyPool,
  });
  const unsubscribeReady = ready.subscribe(() => {});
  await ready.ready();
  unsubscribeReady();
  ready.close();
});

test('reported closure after EOSE must revoke transport readiness', async () => {
  let callbacks!: { oneose(): void; onclose(value: unknown[]): void };
  const pool = {
    publish: () => [Promise.resolve('accepted')],
    subscribeMany: (_relays: string[], _filter: unknown, params: typeof callbacks) => {
      callbacks = params;
      return { close: () => {} };
    },
  } as unknown as SimplePool;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool,
  });
  const unsubscribe = transport.subscribe(() => {});
  try {
    // Callback-level acceptance test, not a NIP-42 wire test. SimplePool
    // aggregates EOSE and cannot expose per-relay auth/read status here.
    callbacks.oneose();
    await transport.ready();
    callbacks.onclose([{ url: 'wss://relay.example', reason: 'auth-required: read' }]);
    await expect(transport.ready()).rejects.toThrow(/auth-required|subscription closed/);
  } finally {
    unsubscribe();
    transport.close();
  }
});

test('a real SimplePool admits EOSE relays and excludes rejected relays', async () => {
  const requests: string[] = [];
  const serve = (label: 'eose' | 'restricted') => Bun.serve({
    port: 0,
    fetch(request, server) {
      return server.upgrade(request) ? undefined : new Response('upgrade required', { status: 426 });
    },
    websocket: {
      message(socket, payload) {
        const wire = JSON.parse(String(payload)) as [string, string];
        if (wire[0] !== 'REQ') return;
        requests.push(label);
        if (label === 'restricted') {
          socket.send(JSON.stringify(['CLOSED', wire[1], 'restricted: read']));
        } else {
          socket.send(JSON.stringify(['EOSE', wire[1]]));
        }
      },
    },
  });
  const a = serve('eose');
  const b = serve('restricted');
  const eoseRelay = `ws://127.0.0.1:${a.port}/`;
  const restrictedRelay = `ws://127.0.0.1:${b.port}/`;
  const pool = new SimplePool();
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: [eoseRelay, restrictedRelay], pool,
  });
  const unsubscribe = transport.subscribe(() => {});
  try {
    await transport.ready();
    expect(requests.sort()).toEqual(['eose', 'restricted']);
    expect(transport.admittedRelays([eoseRelay, restrictedRelay])).toEqual([eoseRelay]);

    const blocked = new Transport({
      secretKey: generateSecretKey(), relays: [restrictedRelay], pool,
    });
    const stop = blocked.subscribe(() => {});
    try {
      await expect(blocked.ready()).rejects.toThrow(/restricted|subscription closed/);
    } finally {
      stop();
      blocked.close();
    }
  } finally {
    unsubscribe();
    transport.close();
    pool.destroy();
    a.stop(true);
    b.stop(true);
  }
});

test('publish rotates relays, fails over, and cools down rejected relays', async () => {
  const calls: string[][] = [];
  const pool = {
    publish: (relays: string[]) => {
      calls.push(relays);
      return relays.map((relay) => relay.includes('b.example')
        ? Promise.reject(new Error('rate-limited: slow down'))
        : Promise.resolve('accepted'));
    },
    subscribeMany: () => ({ close: () => {} }),
  } as unknown as SimplePool;
  const transport = new Transport({
    secretKey: generateSecretKey(),
    relays: ['wss://a.example', 'wss://b.example', 'wss://c.example'],
    pool,
  });
  try {
    const recipient = getPublicKey(generateSecretKey());
    await transport.send(recipient, 'one');
    await transport.send(recipient, 'two');
    await transport.send(recipient, 'three');
    expect(calls).toEqual([
      ['wss://a.example/'],
      ['wss://b.example/'],
      ['wss://c.example/'],
      ['wss://a.example/'],
    ]);
    expect(calls.every((relays) => relays.length === 1)).toBe(true);

    const blockedPool = {
      publish: (relays: string[]) => relays.map(() =>
        Promise.reject(new Error('rate-limited: slow down'))),
      subscribeMany: () => ({ close: () => {} }),
    } as unknown as SimplePool;
    const blocked = new Transport({
      secretKey: generateSecretKey(), relays: ['wss://a.example', 'wss://b.example'],
      pool: blockedPool,
    });
    try {
      const error = await blocked.send(recipient, 'four').catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as Error).message).toContain('all relay publishes failed');
      expect((error as Error).message).toContain('rate-limited');
    } finally {
      blocked.close();
    }
  } finally {
    transport.close();
  }
});

test('transport applies discovered NIP-11 limitation fields', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
    supported_nips: [1, 40, 59],
    limitation: {
      max_content_length: 2,
      max_message_length: 1_024,
      max_event_tags: 2,
      auth_required: true,
      restricted_writes: true,
    },
  }), { status: 200 }))) as unknown as typeof fetch;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}), relayInfo: true,
  });
  try {
    await transport.ready();
    expect(transport.relayPolicy()).toEqual({
      authRequired: true, restrictedWrites: true, paymentRequired: false,
    });
    await expect(transport.send(getPublicKey(generateSecretKey()), 'toolong'))
      .rejects.toThrow('relay limits');
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('refreshes NIP-11 limits and policy when relays change', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => {
    const strict = String(input).includes('strict.example');
    return Promise.resolve(new Response(JSON.stringify({
      limitation: strict
        ? { max_content_length: 2, restricted_writes: true }
        : { max_content_length: 65_536, auth_required: true },
    }), { status: 200 }));
  }) as unknown as typeof fetch;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://loose.example'],
    pool: capturePool({}), relayInfo: true,
  });
  try {
    await transport.ready();
    expect(transport.relayPolicy().authRequired).toBe(true);
    transport.setRelays(['wss://strict.example']);
    await expect(transport.send(getPublicKey(generateSecretKey()), 'toolong'))
      .rejects.toThrow('relay limits');
    expect(transport.relayPolicy()).toEqual({
      authRequired: false, restrictedWrites: true, paymentRequired: false,
    });
    transport.setRelays(['wss://loose.example']);
    await transport.ready();
    expect(transport.relayPolicy()).toEqual({
      authRequired: true, restrictedWrites: false, paymentRequired: false,
    });
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('applies the strictest NIP-11 limits across the agreed relay set', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify({
    limitation: {
      max_content_length: String(input).includes('strict') ? 2_000 : 65_536,
    },
  }), { status: 200 }))) as unknown as typeof fetch;
  const transport = new Transport({
    secretKey: generateSecretKey(),
    relays: ['wss://loose.example', 'wss://strict.example'],
    pool: capturePool({}), relayInfo: true,
  });
  const recipient = getPublicKey(generateSecretKey());
  try {
    await transport.ready();
    expect(await transport.canSend(recipient, 'x'.repeat(3_000))).toBe(false);
    await expect(transport.send(recipient, 'x'.repeat(3_000))).rejects.toThrow('relay limits');
    expect(await transport.canSend(recipient, 'x')).toBe(true);
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('prunes relay info for removed relays and refetches on re-add', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls > 1) throw new Error('unreachable');
    return new Response(JSON.stringify({ limitation: { auth_required: true } }), { status: 200 });
  }) as unknown as typeof fetch;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://a.example'],
    pool: capturePool({}), relayInfo: true,
  });
  try {
    await transport.ready();
    expect(transport.relayPolicy().authRequired).toBe(true);
    transport.setRelays(['wss://b.example']);
    await transport.ready();
    expect(transport.relayPolicy().authRequired).toBe(false);
    transport.setRelays(['wss://a.example']);
    await transport.ready();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(transport.relayPolicy().authRequired).toBe(false);
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('exposes relay payment policy without blocking publish', async () => {
  const captured: { event?: any } = {};
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool(captured),
    relayInfo: { fetch: (() => Promise.resolve(new Response(JSON.stringify({
      limitation: { payment_required: true },
    }), { status: 200 }))) as unknown as typeof fetch },
  });
  try {
    await transport.ready();
    expect(transport.relayPolicy().paymentRequired).toBe(true);
    const recipient = getPublicKey(generateSecretKey());
    await expect(transport.canSend(recipient, 'hello')).resolves.toBe(true);
    await transport.send(recipient, 'hello');
    expect(captured.event).toBeDefined();
  } finally {
    transport.close();
  }
});

test('waits for NIP-11 limits before processing early events', async () => {
  const original = globalThis.fetch;
  let release!: (response: Response) => void;
  const pendingFetch = () => new Promise<Response>((resolve) => { release = resolve; });
  globalThis.fetch = pendingFetch as unknown as typeof fetch;
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    envelope: 'nip44', relayInfo: true,
  });
  const messages: string[] = [];
  const unsubscribe = recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  try {
    await sender.send(getPublicKey(recipientKey), 'too-long-for-advertised-content-limit');
    received.params.onevent(sent.event);
    expect(messages).toEqual([]);
    release(new Response(JSON.stringify({
      limitation: { max_content_length: 1 },
    }), { status: 200 }));
    received.params.oneose();
    await recipient.ready();
    await Bun.sleep(0);
    expect(messages).toEqual([]);
  } finally {
    unsubscribe();
    sender.close();
    recipient.close();
    globalThis.fetch = original;
  }
});

test('expiring mode fails closed when a relay omits NIP-40', async () => {
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
    retention: 300,
    relayInfo: {
      fetch: (async () => new Response(JSON.stringify({
        supported_nips: [1, 59], limitation: {},
      }), { status: 200 })) as unknown as typeof fetch,
    },
  });
  try {
    await expect(transport.ready()).rejects.toThrow('NIP-40');
    await expect(transport.send(getPublicKey(generateSecretKey()), 'stored'))
      .rejects.toThrow('NIP-40');
  } finally {
    transport.close();
  }
});

test('positive retention fetches NIP-11 automatically without relayInfo option', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ supported_nips: [1, 40, 59] }), { status: 200 });
  }) as unknown as typeof fetch;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool({}), retention: 300,
  });
  try {
    await transport.ready();
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(await transport.canSend(getPublicKey(generateSecretKey()), 'stored')).toBe(true);
    await expect(transport.send(getPublicKey(generateSecretKey()), 'stored')).resolves.toBeUndefined();

    const switched = new Transport({
      secretKey: generateSecretKey(), relays: ['wss://relay.example'],
      pool: capturePool({}),
    });
    try {
      await switched.ready();
      expect(calls).toBe(1);
      switched.setEnvelope('nip59', 300);
      await switched.ready();
      expect(calls).toBeGreaterThanOrEqual(2);
    } finally {
      switched.close();
    }
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('stored mode fails closed with missing relay info or an unknown relay', async () => {
  const recipient = getPublicKey(generateSecretKey());
  // A relay whose NIP-11 fetch fails provides no NIP-40 evidence.
  const offline = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool({}), retention: 300,
    relayInfo: {
      fetch: (async () => {
        throw new Error('unreachable');
      }) as unknown as typeof fetch,
    },
  });
  await expect(offline.ready()).rejects.toThrow('NIP-40');
  expect(await offline.canSend(recipient, 'stored')).toBe(false);
  await expect(offline.send(recipient, 'stored')).rejects.toThrow('NIP-40');
  offline.close();

  // A NIP-11 document without supported_nips provides no NIP-40 evidence.
  const bare = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool({}), retention: 300,
    relayInfo: {
      fetch: (async () => new Response(
        JSON.stringify({ limitation: {} }), { status: 200 },
      )) as unknown as typeof fetch,
    },
  });
  await expect(bare.ready()).rejects.toThrow('NIP-40');
  expect(await bare.canSend(recipient, 'stored')).toBe(false);
  bare.close();
});

test('stored mode requires every target relay to advertise NIP-40', async () => {
  const recipient = getPublicKey(generateSecretKey());
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://nip40.example'],
    pool: capturePool({}), retention: 300,
    relayInfo: {
      fetch: (async (input: RequestInfo | URL) => {
        if (!String(input).includes('nip40.example')) throw new Error('unreachable');
        return new Response(JSON.stringify({ supported_nips: [1, 40, 59] }), { status: 200 });
      }) as unknown as typeof fetch,
    },
  });
  try {
    await transport.ready();
    expect(await transport.canSend(recipient, 'stored')).toBe(true);
    await expect(transport.send(recipient, 'stored')).resolves.toBeUndefined();
    // One unknown relay in the target set fails the whole send.
    const mixed = ['wss://nip40.example', 'wss://unknown.example'];
    expect(await transport.canSend(recipient, 'stored', mixed)).toBe(false);
    await expect(transport.send(recipient, 'stored', mixed)).rejects.toThrow('NIP-40');
    expect(await transport.canSend(recipient, 'stored', ['wss://nip40.example'])).toBe(true);
  } finally {
    transport.close();
  }
});

test('receive limits follow the subscription relay set', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => Promise.resolve(new Response(JSON.stringify({
    limitation: String(input).includes('strict')
      ? { max_content_length: 1 }
      : { max_content_length: 65_536 },
  }), { status: 200 }))) as unknown as typeof fetch;
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey,
    relays: ['wss://strict.example', 'wss://loose.example'],
    pool: capturePool(received), envelope: 'nip44', relayInfo: true,
  });
  try {
    await sender.send(recipientPubkey, 'longer-than-one');
    await recipient.ready();
    const messages: string[] = [];
    recipient.subscribeOn(['wss://loose.example'], (_pubkey, plaintext) => messages.push(plaintext));
    received.params.onevent(sent.event);
    await Bun.sleep(0);
    expect(messages).toEqual(['longer-than-one']);
  } finally {
    sender.close();
    recipient.close();
    globalThis.fetch = original;
  }
});

test('requires two available tags for expiring gift wraps', async () => {
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
    retention: 300,
    relayInfo: {
      fetch: (async () => new Response(JSON.stringify({
        supported_nips: [1, 40, 59], limitation: { max_event_tags: 1 },
      }), { status: 200 })) as unknown as typeof fetch,
    },
  });
  try {
    await transport.ready();
    await expect(transport.send(getPublicKey(generateSecretKey()), 'stored'))
      .rejects.toThrow('message');
  } finally {
    transport.close();
  }
});

test('direct NIP-44 mode uses kind 24133 without NIP-59 layers', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any; filter?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(getPublicKey(recipientKey), 'private');
  expect(sent.event.kind).toBe(24_133);
  expect(sent.event.tags).toEqual([['p', getPublicKey(recipientKey)]]);
  expect(sent.event.content).not.toContain('private');

  const received: { filter?: any; params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    envelope: 'nip44',
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  expect(received.filter).toEqual({
    kinds: [24_133], '#p': [getPublicKey(recipientKey)], limit: 0,
  });
  received.params.onevent(sent.event);
  expect(messages).toEqual(['private']);
  sender.close();
  recipient.close();
});

test('uses an application auth signer for NIP-42 challenges', async () => {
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
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturing,
    authSigner: (template) => finalizeEvent(template, accountKey),
  });
  try {
    await transport.send(getPublicKey(generateSecretKey()), 'private');
    await authDone;
    expect(authPubkey).toBe(getPublicKey(accountKey));
  } finally {
    transport.close();
  }
});

test('stored NIP-59 mode uses expiring kind 1059', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  await sender.send(getPublicKey(recipientKey), 'stored');
  expect(sent.event.kind).toBe(1_059);
  expect(sent.event.tags[0]).toEqual(['p', getPublicKey(recipientKey)]);
  expect(sent.event.tags[1][0]).toBe('expiration');
  expect(Number(sent.event.tags[1][1])).toBeGreaterThan(Math.floor(Date.now() / 1_000));

  const received: { filter?: any; params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  expect(received.filter).toEqual({
    kinds: [1_059], '#p': [getPublicKey(recipientKey)], limit: 100,
  });
  received.params.onevent(sent.event);
  await Bun.sleep(0);
  expect(messages).toEqual(['stored']);
  sender.close();
  recipient.close();
});

test('rejects stored wrappers with an outer expiration beyond 300 seconds', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  await sender.send(recipientPubkey, 'stored');

  const sealJson = nip44.v2.decrypt(
    sent.event.content,
    nip44.v2.utils.getConversationKey(recipientKey, sent.event.pubkey),
  );
  const now = Math.floor(Date.now() / 1_000);
  const wrapperKey = generateSecretKey();
  const wrapper = finalizeEvent({
    kind: 1_059,
    created_at: now,
    tags: [['p', recipientPubkey], ['expiration', String(now + 500)]],
    content: nip44.v2.encrypt(
      sealJson,
      nip44.v2.utils.getConversationKey(wrapperKey, recipientPubkey),
    ),
  }, wrapperKey);

  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  await Bun.sleep(0);
  expect(messages).toEqual([]);
  sender.close();
  recipient.close();
});

test('requires stored wrap expiration to equal the rumor deadline', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  await sender.send(recipientPubkey, 'stored');

  const sealJson = nip44.v2.decrypt(
    sent.event.content,
    nip44.v2.utils.getConversationKey(recipientKey, sent.event.pubkey),
  );
  const seal = JSON.parse(sealJson);
  const rumor = JSON.parse(nip44.v2.decrypt(
    seal.content,
    nip44.v2.utils.getConversationKey(recipientKey, seal.pubkey),
  ));
  const now = Math.floor(Date.now() / 1_000);
  const rewrap = (expiration: number) => {
    const wrapperKey = generateSecretKey();
    return finalizeEvent({
      kind: 1_059,
      created_at: now,
      tags: [['p', recipientPubkey], ['expiration', String(expiration)]],
      content: nip44.v2.encrypt(
        sealJson,
        nip44.v2.utils.getConversationKey(wrapperKey, recipientPubkey),
      ),
    }, wrapperKey);
  };

  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    retention: 300, relayInfo: nip40RelayInfo,
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  // One second short of rumor.created_at + retention was inside the old
  // accepted range; the draft requires exact equality.
  received.params.onevent(rewrap(rumor.created_at + 299));
  await Bun.sleep(0);
  expect(messages).toEqual([]);
  received.params.onevent(rewrap(rumor.created_at + 300));
  await Bun.sleep(0);
  expect(messages).toEqual(['stored']);
  sender.close();
  recipient.close();
});

test('rejects a rumor carrying an extra tag', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const now = Math.floor(Date.now() / 1_000);
  const rumor: any = {
    id: '',
    pubkey: getPublicKey(senderKey),
    created_at: now,
    kind: 24_133,
    tags: [['expiration', String(now + 600)], ['alt', 'extra']],
    content: 'extra',
  };
  rumor.id = getEventHash(rumor);
  const seal = finalizeEvent({
    kind: 13,
    created_at: now,
    tags: [],
    content: nip44.v2.encrypt(
      JSON.stringify(rumor),
      nip44.v2.utils.getConversationKey(senderKey, recipientPubkey),
    ),
  }, senderKey);
  const wrapperKey = generateSecretKey();
  const wrapper = finalizeEvent({
    kind: 21_059,
    created_at: now,
    tags: [['p', recipientPubkey]],
    content: nip44.v2.encrypt(
      JSON.stringify(seal),
      nip44.v2.utils.getConversationKey(wrapperKey, recipientPubkey),
    ),
  }, wrapperKey);

  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  expect(messages).toEqual([]);
  recipient.close();
});

test('rejects a signed rumor', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const now = Math.floor(Date.now() / 1_000);
  const rumor: any = {
    id: '',
    pubkey: getPublicKey(senderKey),
    created_at: now,
    kind: 24_133,
    tags: [['expiration', String(now + 600)]],
    content: 'signed',
    sig: '00'.repeat(64),
  };
  rumor.id = getEventHash(rumor);
  const seal = finalizeEvent({
    kind: 13,
    created_at: now,
    tags: [],
    content: nip44.v2.encrypt(
      JSON.stringify(rumor),
      nip44.v2.utils.getConversationKey(senderKey, recipientPubkey),
    ),
  }, senderKey);
  const wrapperKey = generateSecretKey();
  const wrapper = finalizeEvent({
    kind: 21_059,
    created_at: now,
    tags: [['p', recipientPubkey]],
    content: nip44.v2.encrypt(
      JSON.stringify(seal),
      nip44.v2.utils.getConversationKey(wrapperKey, recipientPubkey),
    ),
  }, wrapperKey);
  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  expect(messages).toEqual([]);
  recipient.close();
});

test('direct mode enforces a fresh created_at window', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(getPublicKey(recipientKey), 'private');
  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    envelope: 'nip44',
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  const direct = (created_at: number) => finalizeEvent({
    kind: 24_133,
    created_at,
    tags: [['p', getPublicKey(recipientKey)]],
    content: sent.event.content,
  }, senderKey);
  const now = Math.floor(Date.now() / 1_000);
  received.params.onevent(direct(now - 601));
  received.params.onevent(direct(now + 301));
  received.params.onevent(direct(now - 600));
  received.params.onevent(direct(now + 300));
  expect(messages).toEqual(['private', 'private']);
  sender.close();
  recipient.close();
});

test('NIP-59 timestamp randomization uses a CSPRNG', async () => {
  const original = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return original(); };
  try {
    const transport = new Transport({
      secretKey: generateSecretKey(), relays: ['wss://relay.example'],
      pool: capturePool({}),
    });
    await transport.send(getPublicKey(generateSecretKey()), 'x');
    transport.close();
  } finally {
    Math.random = original;
  }
  expect(calls).toBe(0);
});

test('transport rejects invalid sends and relay changes', async () => {
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
  });
  await expect(transport.send('not-a-key', 'x')).rejects.toThrow('message');
  await expect(transport.send(getPublicKey(generateSecretKey()), '')).rejects.toThrow('message');
  expect(() => transport.setRelays([])).toThrow('relays');
  transport.close();
});

test('subscription leases and key rotation isolate pool identities and decrypt in-flight events', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const oldPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(oldPubkey, 'addressed-to-old-key');

  const received: { params?: any } = {};
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    envelope: 'nip44',
  });
  const messages: string[] = [];
  const unsubscribeOld = recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  const rotation = recipient.createRotation();
  rotation.apply();
  // Even after key rotation, the existing overlap subscription still opens
  // events addressed to the key pair it was created with.
  received.params.onevent(sent.event);
  expect(messages).toEqual(['addressed-to-old-key']);
  unsubscribeOld();
  sender.close();
  recipient.close();
});

test('key rotation is atomic when the relay pool capacity check fails', () => {
  const relay = 'wss://relay.example';
  const limited = new RelayPool({ maxRelays: 1 });
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: [relay], pool: limited, envelope: 'nip44',
  });
  try {
    const oldSecretKey = transport.secretKey;
    const oldPublicKey = transport.publicKey;
    expect(() => transport.createRotation().apply()).toThrow('Relay pool limit reached');
    expect(transport.secretKey).toBe(oldSecretKey);
    expect(transport.publicKey).toBe(oldPublicKey);
    expect(limited.relays()).toEqual([...transport.relays]);
  } finally {
    transport.close();
    limited.close();
  }

  const pool = new RelayPool({ maxRelays: 2 });
  const rotated = new Transport({
    secretKey: generateSecretKey(), relays: [relay], pool, envelope: 'nip44',
  });
  try {
    const rotation = rotated.createRotation();
    expect(rotation.publicKey).not.toBe(rotated.publicKey);
    rotation.apply();
    expect(rotated.publicKey).toBe(rotation.publicKey);
    expect(pool.relays()).toEqual([...rotated.relays]);
  } finally {
    rotated.close();
    pool.close();
  }
});

test('transport accepts injectable relayInfo fetch options', async () => {
  const calls: string[] = [];
  const transport = new Transport({
    secretKey: generateSecretKey(),
    relays: ['wss://custom.example'],
    pool: capturePool({}),
    relayInfo: {
      timeoutMs: 1_000,
      fetch: ((input: string) => {
        calls.push(String(input));
        return Promise.resolve(new Response(JSON.stringify({
          limitation: { auth_required: true },
        }), { status: 200 }));
      }) as unknown as typeof fetch,
    },
  });
  await transport.ready();
  expect(calls).toEqual(['https://custom.example/']);
  expect(transport.relayPolicy().authRequired).toBe(true);
  transport.close();
});

test('readiness rejects after subscriptions close before ready() is called', async () => {
  const closes: Array<() => void> = [];
  let handleClosed = 0;
  const pool = {
    subscribeMany: (_relays: string[], _filter: unknown, params: {
      oneose(): void; onclose(value: unknown[]): void;
    }) => {
      queueMicrotask(() => params.onclose(['blocked']));
      return { close: () => { handleClosed++; } };
    },
    publish: () => [],
  } as unknown as SimplePool;
  const transport = new Transport({ relays: ['wss://relay.example'], pool });
  const unsubscribe = transport.subscribe(() => {});
  closes.push(unsubscribe);
  await Bun.sleep(10);
  await expect(transport.ready()).rejects.toThrow('readiness');
  // Closing the transport disposes the still-tracked subscription handle.
  transport.close();
  expect(handleClosed).toBe(1);
});

test('unsubscribing before EOSE does not poison later readiness', async () => {
  const pool = {
    subscribeMany: () => ({ close: () => {} }),
    publish: () => [],
  } as unknown as SimplePool;
  const transport = new Transport({ relays: ['wss://relay.example'], pool });
  const unsubscribe = transport.subscribe(() => {});
  unsubscribe();
  await expect(transport.ready()).resolves.toBeUndefined();
  transport.close();
});

test('transport close disposes subscription handles without an explicit unsubscribe', async () => {
  let closed = 0;
  const pool = {
    subscribeMany: (_relays: string[], _filter: unknown, params: { oneose(): void }) => {
      queueMicrotask(() => params.oneose());
      return { close: () => { closed++; } };
    },
    publish: () => [],
  } as unknown as SimplePool;
  const transport = new Transport({ relays: ['wss://relay.example'], pool });
  transport.subscribe(() => {});
  await transport.ready();
  transport.close();
  expect(closed).toBe(1);
});

test('prepared publication preserves the exact signed event and authenticated receive metadata', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const received: { params?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
  });
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: unknown[] = [];
  recipient.subscribeWithMetadata((pubkey, plaintext, metadata) =>
    messages.push({ pubkey, plaintext, metadata }));
  try {
    const prepared = await sender.prepareEvent(getPublicKey(recipientKey), 'chunk:v1:eA');
    expect(sent.event).toBeUndefined();
    await sender.publishPrepared(prepared);
    expect(sent.event.id).toBe(prepared.id);
    expect(getEventHash(sent.event)).toBe(prepared.id);
    expect(sent.event.pubkey).not.toBe(getPublicKey(senderKey));
    received.params.onevent({ ...sent.event, sig: '0'.repeat(128) });
    expect(messages).toEqual([]);
    received.params.onevent(sent.event);
    expect(messages).toEqual([{
      pubkey: getPublicKey(senderKey), plaintext: 'chunk:v1:eA',
      metadata: { eventId: prepared.id, outerPubkey: sent.event.pubkey },
    }]);
    await expect(sender.publishPrepared(prepared)).rejects.toThrow('stale');
    await expect(recipient.publishPrepared(prepared)).rejects.toThrow('stale');
  } finally {
    sender.close();
    recipient.close();
  }
});

test('prepared events enforce exact relay limits and reject stale rotation, envelope, expiry and close', async () => {
  const captured: { event?: any } = {};
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: capturePool(captured), envelope: 'nip44',
    relayInfo: { fetch: (async () => new Response(JSON.stringify({
      limitation: { max_content_length: 1_500 },
    }))) as unknown as typeof fetch },
  });
  const recipient = getPublicKey(generateSecretKey());
  try {
    await expect(transport.prepareEvent(recipient, 'x'.repeat(2_000))).rejects.toThrow('relay limits');
    const rotated = await transport.prepareEvent(recipient, 'x');
    transport.createRotation().apply();
    await expect(transport.publishPrepared(rotated)).rejects.toThrow('stale');
    const switched = await transport.prepareEvent(recipient, 'x');
    transport.setEnvelope('nip59', 0);
    await expect(transport.publishPrepared(switched)).rejects.toThrow('stale');
    const relayed = await transport.prepareEvent(recipient, 'x');
    transport.setRelays(['wss://relay.example', 'wss://other.example']);
    await expect(transport.publishPrepared(relayed)).rejects.toThrow('stale');
    const expired = await transport.prepareEvent(recipient, 'x');
    const original = Date.now;
    Date.now = () => original() + 121_000;
    try {
      await expect(transport.publishPrepared(expired)).rejects.toThrow('stale');
    } finally {
      Date.now = original;
    }
    const closed = await transport.prepareEvent(recipient, 'x');
    transport.close();
    await expect(transport.publishPrepared(closed)).rejects.toThrow('stale');
    expect(captured.event).toBeUndefined();
  } finally {
    transport.close();
  }
});

test('NIP-59 receive metadata binds seal sender, not arbitrary signed outer pubkey', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const received: { params?: any } = {};
  const sender = new Transport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
  });
  const recipient = new Transport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: Array<{ sender: string; outer: string }> = [];
  recipient.subscribeWithMetadata((bound, _plaintext, meta) =>
    messages.push({ sender: bound, outer: meta.outerPubkey }));
  try {
    await sender.send(getPublicKey(recipientKey), 'secret');
    received.params.onevent(sent.event);
    expect(messages).toEqual([{
      sender: getPublicKey(senderKey), outer: sent.event.pubkey,
    }]);
    expect(messages[0]!.outer).not.toBe(messages[0]!.sender);
    received.params.onevent({ ...sent.event, pubkey: getPublicKey(generateSecretKey()) });
    expect(messages).toHaveLength(1);
  } finally {
    sender.close();
    recipient.close();
  }
});

test('a throwing relay subscription cleans up its lease and propagates', () => {
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'],
    pool: { subscribeMany: () => { throw new Error('subscribe failed'); } } as unknown as SimplePool,
  });
  expect(() => transport.subscribe(() => {})).toThrow('subscribe failed');
  transport.close();
});

test('subscription cleanup closes once even when close throws', () => {
  let closes = 0;
  const pool = {
    subscribeMany: () => ({ close: () => { closes++; throw new Error('close failed'); } }),
  } as unknown as SimplePool;
  const transport = new Transport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool,
  });
  const unsubscribe = transport.subscribe(() => {});
  expect(() => unsubscribe()).not.toThrow();
  expect(closes).toBe(1);
  transport.close();
});
