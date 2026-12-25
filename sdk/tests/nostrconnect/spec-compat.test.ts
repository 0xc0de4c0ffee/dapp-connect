import { expect, test } from 'bun:test';
import { getPublicKey, generateSecretKey } from 'nostr-tools';
import {
  createNostrConnectURI, parseBunkerInput, toBunkerURL,
} from 'nostr-tools/nip46';
import {
  NostrConnectClient, parseConnectionPointer, parseRequest, parseResponse,
  createBunkerUri, createNostrConnectUri, generateSecretKey as generateKey,
} from '@dapp-connect/sdk/nostrconnect';
import { TestChannel } from '../support/channel.ts';

const relays = ['wss://relay.example'];

test('NIP-46 URIs interoperate with nostr-tools pointer helpers', async () => {
  const key = generateSecretKey();
  const pubkey = getPublicKey(key);

  const bunker = createBunkerUri({ remoteSignerSecretKey: key, relays, secret: 'secret-1' });
  expect(await parseBunkerInput(bunker)).toEqual({
    pubkey, relays: ['wss://relay.example/'], secret: 'secret-1',
  });
  const toolBunker = toBunkerURL({ pubkey, relays: ['wss://relay.example'], secret: 'secret-2' });
  expect(parseConnectionPointer(toolBunker)).toEqual({
    kind: 'bunker', scheme: 'bunker', remoteSignerPubkey: pubkey,
    relays: ['wss://relay.example/'], secret: 'secret-2',
  });

  const connect = createNostrConnectUri({
    clientSecretKey: key,
    relays,
    secret: 'secret-3',
    permissions: ['sign_event:1', 'nip44_encrypt'],
    metadata: { name: 'Example', url: 'https://example.com', image: 'https://example.com/i.png' },
  });
  expect(parseConnectionPointer(connect)).toMatchObject({
    kind: 'nostrconnect', scheme: 'nostrconnect', clientPubkey: pubkey,
    relays: ['wss://relay.example/'], secret: 'secret-3',
    permissions: ['nip44_encrypt', 'sign_event:1'],
    metadata: { name: 'Example', url: 'https://example.com', image: 'https://example.com/i.png' },
  });
  const toolConnect = createNostrConnectURI({
    clientPubkey: pubkey, relays: ['wss://relay.example'], secret: 'secret-4',
    perms: ['ping'], name: 'Tool',
  });
  expect(parseConnectionPointer(toolConnect)).toMatchObject({
    kind: 'nostrconnect', clientPubkey: pubkey, secret: 'secret-4',
    permissions: ['ping'], metadata: { name: 'Tool' },
  });
});

test('NIP-46 URI parsing rejects credentials, paths, and fragments', () => {
  const key = generateSecretKey();
  const pubkey = getPublicKey(key);
  const base = `bunker://${pubkey}?relay=${encodeURIComponent('wss://relay.example')}&secret=s`;
  const reverse = `nostrconnect://${pubkey}?relay=${encodeURIComponent('wss://relay.example')}&secret=s`;
  for (const uri of [
    base.replace('bunker://', 'bunker://user:pass@'),
    base.replace(`bunker://${pubkey}`, `bunker://${pubkey}/path`),
    `${base}#frag`,
    reverse.replace('nostrconnect://', 'nostrconnect://user:pass@'),
    reverse.replace(`nostrconnect://${pubkey}`, `nostrconnect://${pubkey}/path`),
    `${reverse}#frag`,
  ]) {
    expect(() => parseConnectionPointer(uri)).toThrow('Connection URI');
  }
  // A trailing root slash is normalized by WHATWG URL parsing and remains valid.
  expect(parseConnectionPointer(base.replace('?relay=', '/?relay=')).kind).toBe('bunker');
});

test('NIP-46 request and response parsers enforce their exact wire shapes', () => {
  expect(parseRequest(JSON.stringify({ id: '1', method: 'ping', params: [] })))
    .toEqual({ id: '1', method: 'ping', params: [] });
  expect(parseResponse(JSON.stringify({ id: '1', result: 'pong' })))
    .toEqual({ id: '1', result: 'pong' });
  expect(parseResponse(JSON.stringify({ id: '1', error: 'denied' })))
    .toEqual({ id: '1', error: 'denied' });
  expect(parseResponse(JSON.stringify({ id: '1', result: 'auth_url', error: 'https://auth.example' })))
    .toEqual({ id: '1', result: 'auth_url', error: 'https://auth.example' });

  expect(() => parseRequest(JSON.stringify({
    id: '1', method: 'ping', params: [], extra: true,
  }))).toThrow('request is invalid');
  expect(() => parseResponse(JSON.stringify({ id: '1' }))).toThrow('response is invalid');
  expect(() => parseResponse(JSON.stringify({
    id: '1', method: 'ping', params: [],
  }))).toThrow('response is invalid');
  expect(() => parseResponse(JSON.stringify({ id: '1', result: 1 }))).toThrow('response is invalid');
});

test('bunker connect omits trailing optional params unless provided', async () => {
  const clientKey = generateKey();
  const signerKey = generateSecretKey();
  const signerPubkey = getPublicKey(signerKey);
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));

  const connectParams = async (options: { permissions?: string[]; metadata?: { name: string } } = {}) => {
    const channel = new TestChannel(getPublicKey(clientKey));
    const client = new NostrConnectClient({
      secretKey: clientKey, channel, ...options,
    });
    channel.send = async (_recipient, payload) => {
      channel.sent.push({ recipient: _recipient, payload });
      const request = JSON.parse(payload) as { id: string; method: string };
      const result = request.method === 'connect' ? 'ack'
        : request.method === 'switch_relays' ? 'null' : 'pong';
      queueMicrotask(() => channel.receive(signerPubkey, JSON.stringify({
        id: request.id, result,
      })));
    };
    try {
      await client.connect(pointer);
      const sent = JSON.parse(channel.sent[0]!.payload) as { params: string[] };
      return sent.params;
    } finally {
      client.close();
    }
  };

  expect(await connectParams()).toHaveLength(2);
  expect(await connectParams({ permissions: ['sign_event:1'] })).toEqual([
    signerPubkey, '', 'sign_event:1',
  ]);
  expect(await connectParams({ metadata: { name: 'Example' } })).toEqual([
    signerPubkey, '', '', '{"name":"Example"}',
  ]);
});

test('reverse pairing rejects an error response that also carries the secret', async () => {
  const clientKey = generateKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({
    clientSecretKey: clientKey, relays, secret: 'pairing-secret',
  }));
  const channel = new TestChannel(getPublicKey(clientKey));
  const client = new NostrConnectClient({
    secretKey: clientKey, channel, pairingTimeoutMs: 10,
  });
  const connecting = client.connect(pointer);
  channel.receive(getPublicKey(generateSecretKey()), JSON.stringify({
    id: 'pair', result: pointer.secret, error: 'denied',
  }));
  await expect(connecting).rejects.toThrow('timed out');
  expect(client.state).toBeUndefined();
  expect(client.rpc).toBeUndefined();
  expect(channel.handlers.size).toBe(0);
});

test('programmatic pointers are normalized before use', async () => {
  const clientKey = generateKey();
  const channel = new TestChannel(getPublicKey(clientKey));
  const client = new NostrConnectClient({ secretKey: clientKey, channel });
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: generateSecretKey(), relays,
  }));
  await expect(client.connect({ ...pointer, relays: ['https://bad.example'] } as never))
    .rejects.toThrow('ws:// or wss://');
  await expect(client.connect({ ...pointer, remoteSignerPubkey: 'bad' } as never))
    .rejects.toThrow('Connection pointer');
  expect(channel.handlers.size).toBe(0);
});
