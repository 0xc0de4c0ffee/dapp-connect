import { expect, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, nip44 } from 'nostr-tools';
import type { SimplePool } from 'nostr-tools/pool';
import { ErcXTransport } from 'dapp-connect/ercx';
import { outerExpiration } from '../../src/ercx/envelope.ts';
import { capturePool } from '../support/pool.ts';

test('ERC-X transport uses ephemeral NIP-59 wrapper and encrypted rumor', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const captured: { event?: any } = {};
  const transport = new ErcXTransport({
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
  for (const createdAt of [seal.created_at, event.created_at]) {
    expect(createdAt).toBeLessThan(rumor.created_at);
    expect(createdAt).toBeGreaterThanOrEqual(rumor.created_at - twoDays);
  }
  transport.close();
});

test('ERC-X treats the NIP-11 created_at lower limit as an absolute timestamp', async () => {
  const now = Math.floor(Date.now() / 1_000);
  const recipientKey = generateSecretKey();
  const captured: { event?: any } = {};
  const sender = new ErcXTransport({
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

test('ERC-X refuses to publish before a relay NIP-11 lower timestamp', async () => {
  const transport = new ErcXTransport({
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

test('ERC-X transport receives valid events and filters by recipient', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
  });
  await sender.send(getPublicKey(recipientKey), 'hello');

  const received: { filter?: any; params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X rejects outer tags with extra values in either envelope', () => {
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

test('ERC-X readiness fails when relays close before EOSE', async () => {
  const streams: Array<{ params?: any }> = [];
  const closedPool = {
    publish: () => [Promise.resolve('accepted')],
    subscribeMany: (_relays: string[], _filter: any, params: any) => {
      streams.push({ params });
      queueMicrotask(() => params.onclose([{ url: 'wss://relay.example', reason: 'unsupported' }]));
      return { close: () => {} };
    },
  } as unknown as SimplePool;
  const failed = new ErcXTransport({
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
  const ready = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: readyPool,
  });
  const unsubscribeReady = ready.subscribe(() => {});
  await ready.ready();
  unsubscribeReady();
  ready.close();
});

test('ERC-X transport applies discovered NIP-11 limitation fields', async () => {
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
  const transport = new ErcXTransport({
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

test('ERC-X refreshes NIP-11 limits and policy when relays change', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => {
    const strict = String(input).includes('strict.example');
    return Promise.resolve(new Response(JSON.stringify({
      limitation: strict
        ? { max_content_length: 2, restricted_writes: true }
        : { max_content_length: 65_536, auth_required: true },
    }), { status: 200 }));
  }) as unknown as typeof fetch;
  const transport = new ErcXTransport({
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
    expect(transport.relayPolicy()).toEqual({
      authRequired: true, restrictedWrites: false, paymentRequired: false,
    });
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('ERC-X exposes relay payment policy without blocking publish', async () => {
  const captured: { event?: any } = {};
  const transport = new ErcXTransport({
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

test('ERC-X waits for NIP-11 limits before processing early events', async () => {
  const original = globalThis.fetch;
  let release!: (response: Response) => void;
  const pendingFetch = () => new Promise<Response>((resolve) => { release = resolve; });
  globalThis.fetch = pendingFetch as unknown as typeof fetch;
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  const received: { params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X expiring mode fails closed when a relay omits NIP-40', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
    supported_nips: [1, 59],
    limitation: {},
  }), { status: 200 }))) as unknown as typeof fetch;
  const transport = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
    relayInfo: true, retention: 300,
  });
  try {
    await transport.ready();
    await expect(transport.send(getPublicKey(generateSecretKey()), 'stored'))
      .rejects.toThrow('NIP-40');
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('ERC-X applies relay policy only to the target relay set', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => {
    const url = String(input);
    return Promise.resolve(new Response(JSON.stringify(
      url.includes('nip40.example')
        ? { supported_nips: [1, 40, 59], limitation: {} }
        : { supported_nips: [1, 59], limitation: {} },
    ), { status: 200 }));
  }) as unknown as typeof fetch;
  const transport = new ErcXTransport({
    secretKey: generateSecretKey(),
    relays: ['wss://nip40.example', 'wss://plain.example'],
    pool: capturePool({}), relayInfo: true, retention: 300,
  });
  try {
    await transport.ready();
    await expect(transport.send(
      getPublicKey(generateSecretKey()), 'stored', ['wss://plain.example'],
    )).rejects.toThrow('NIP-40');
    await expect(transport.send(
      getPublicKey(generateSecretKey()), 'stored', ['wss://nip40.example'],
    )).resolves.toBeUndefined();
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('ERC-X receive limits follow the subscription relay set', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string) => Promise.resolve(new Response(JSON.stringify({
    limitation: String(input).includes('strict')
      ? { max_content_length: 1 }
      : { max_content_length: 65_536 },
  }), { status: 200 }))) as unknown as typeof fetch;
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  const received: { params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X requires two available tags for expiring gift wraps', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
    limitation: { max_event_tags: 1 },
  }), { status: 200 }))) as unknown as typeof fetch;
  const transport = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
    relayInfo: true, retention: 300,
  });
  try {
    await transport.ready();
    await expect(transport.send(getPublicKey(generateSecretKey()), 'stored'))
      .rejects.toThrow('message');
  } finally {
    transport.close();
    globalThis.fetch = original;
  }
});

test('ERC-X direct NIP-44 mode uses kind 24133 without NIP-59 layers', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any; filter?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(getPublicKey(recipientKey), 'private');
  expect(sent.event.kind).toBe(24_133);
  expect(sent.event.tags).toEqual([['p', getPublicKey(recipientKey)]]);
  expect(sent.event.content).not.toContain('private');

  const received: { filter?: any; params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X uses an application auth signer for NIP-42 challenges', async () => {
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
  const transport = new ErcXTransport({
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

test('ERC-X stored NIP-59 mode uses expiring kind 1059', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    retention: 300,
  });
  await sender.send(getPublicKey(recipientKey), 'stored');
  expect(sent.event.kind).toBe(1_059);
  expect(sent.event.tags[0]).toEqual(['p', getPublicKey(recipientKey)]);
  expect(sent.event.tags[1][0]).toBe('expiration');
  expect(Number(sent.event.tags[1][1])).toBeGreaterThan(Math.floor(Date.now() / 1_000));

  const received: { filter?: any; params?: any } = {};
  const recipient = new ErcXTransport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    retention: 300,
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  expect(received.filter).toEqual({
    kinds: [1_059], '#p': [getPublicKey(recipientKey)], limit: 100,
  });
  received.params.onevent(sent.event);
  expect(messages).toEqual(['stored']);
  sender.close();
  recipient.close();
});

test('ERC-X rejects stored wrappers with an outer expiration beyond 300 seconds', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const recipientPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    retention: 300,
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
  const recipient = new ErcXTransport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
    retention: 300,
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  expect(messages).toEqual([]);
  sender.close();
  recipient.close();
});

test('ERC-X rejects a rumor carrying an extra tag', async () => {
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
  const recipient = new ErcXTransport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  expect(messages).toEqual([]);
  recipient.close();
});

test('ERC-X rejects a signed rumor', async () => {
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
  const recipient = new ErcXTransport({
    secretKey: recipientKey, relays: ['wss://relay.example'], pool: capturePool(received),
  });
  const messages: string[] = [];
  recipient.subscribe((_pubkey, plaintext) => messages.push(plaintext));
  received.params.onevent(wrapper);
  expect(messages).toEqual([]);
  recipient.close();
});

test('ERC-X direct mode enforces a fresh created_at window', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(getPublicKey(recipientKey), 'private');
  const received: { params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X NIP-59 timestamp randomization uses a CSPRNG', async () => {
  const original = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return original(); };
  try {
    const transport = new ErcXTransport({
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

test('ERC-X transport rejects invalid sends and relay changes', async () => {
  const transport = new ErcXTransport({
    secretKey: generateSecretKey(), relays: ['wss://relay.example'], pool: capturePool({}),
  });
  await expect(transport.send('not-a-key', 'x')).rejects.toThrow('message');
  await expect(transport.send(getPublicKey(generateSecretKey()), '')).rejects.toThrow('message');
  expect(() => transport.setRelays([])).toThrow('relays');
  transport.close();
});

test('ERC-X subscription leases and key rotation isolate pool identities and decrypt in-flight events', async () => {
  const senderKey = generateSecretKey();
  const recipientKey = generateSecretKey();
  const oldPubkey = getPublicKey(recipientKey);
  const sent: { event?: any } = {};
  const sender = new ErcXTransport({
    secretKey: senderKey, relays: ['wss://relay.example'], pool: capturePool(sent),
    envelope: 'nip44',
  });
  await sender.send(oldPubkey, 'addressed-to-old-key');

  const received: { params?: any } = {};
  const recipient = new ErcXTransport({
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

test('ERC-X transport accepts injectable relayInfo fetch options', async () => {
  const calls: string[] = [];
  const transport = new ErcXTransport({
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
  const transport = new ErcXTransport({ relays: ['wss://relay.example'], pool });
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
  const transport = new ErcXTransport({ relays: ['wss://relay.example'], pool });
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
  const transport = new ErcXTransport({ relays: ['wss://relay.example'], pool });
  transport.subscribe(() => {});
  await transport.ready();
  transport.close();
  expect(closed).toBe(1);
});
