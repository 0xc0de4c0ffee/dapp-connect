import { expect, test } from 'bun:test';
import { finalizeEvent } from 'nostr-tools';
import { type ConnectionChannel } from 'dapp-connect';
import { NostrConnectClient, RemoteSigner, createBunkerUri, createNostrConnectUri, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

const relays = ['wss://relay.example'];

class Bus {
  failLogout = false;
  failFirstAck = false;
  dropConnect = false;
  handlers = new Map<string, Set<(sender: string, payload: string) => void>>();
  endpoint(publicKey: string): ConnectionChannel {
    return {
      send: async (recipient, payload) => {
        const data = JSON.parse(payload);
        if (this.failLogout && data.method === 'logout') throw new Error('logout failed');
        if (this.dropConnect && data.method === 'connect') return;
        if (this.failFirstAck && !data.method && ['ack', 'pair-secret'].includes(data.result)) {
          this.failFirstAck = false;
          throw new Error('ack publish failed');
        }
        for (const handler of [...(this.handlers.get(recipient) ?? [])]) handler(publicKey, payload);
      },
      subscribe: (handler) => {
        const handlers = this.handlers.get(publicKey) ?? new Set();
        handlers.add(handler);
        this.handlers.set(publicKey, handlers);
        return () => handlers.delete(handler);
      },
    };
  }
}

function bunkerSetup(bus: Bus) {
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays, secret: 'pair-secret' }));
  const signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays });
  return { clientKey, signerKey, pointer, signer };
}

test('waitForActive rejects when the signer closes before pairing', async () => {
  const bus = new Bus();
  const { signer } = bunkerSetup(bus);
  const waiting = signer.waitForActive(1_000);
  signer.close();
  await expect(waiting).rejects.toThrow('closed');
});

test('cancels pending pairing and rejects concurrent attempts', async () => {
  const bus = new Bus();
  bus.dropConnect = true;
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  await signer.accept(pointer);
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  const connecting = client.connect(pointer);
  await expect(client.connect(pointer)).rejects.toThrow('already in progress');
  await Bun.sleep(5);
  client.close();
  await expect(connecting).rejects.toThrow('closed');
  expect(client.state).toBeUndefined();
  signer.close();
});

test('reconnects through nostrconnect after close', async () => {
  const bus = new Bus();
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: clientKey, relays, secret: 'pair' }));
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  let signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays });
  const first = client.connect(pointer);
  await Bun.sleep(5);
  await signer.accept(pointer);
  await first;
  client.close();
  signer.close();

  signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays });
  const second = client.connect(pointer);
  await Bun.sleep(5);
  await signer.accept(pointer);
  await expect(second).resolves.toMatchObject({ status: 'active' });
  client.close();
  signer.close();
});

test('retries bunker pairing after the first acknowledgement send fails', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  await signer.accept(pointer);
  bus.failFirstAck = true;
  const first = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  const connecting = first.connect(pointer);
  for (let i = 0; i < 100 && bus.failFirstAck; i++) await Bun.sleep(1);
  expect(bus.failFirstAck).toBe(false);
  first.close();
  await expect(connecting).rejects.toThrow();
  expect(signer.state?.status).toBe('closed');
  const retry = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await expect(retry.connect(pointer)).resolves.toMatchObject({ status: 'active' });
  retry.close();
  signer.close();
});

test('close cancels signer acceptance waiting for relay readiness', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const sent: string[] = [];
  const signerKey = generateSecretKey();
  const clientKey = generateSecretKey();
  const channel: ConnectionChannel = {
    ready: () => ready,
    send: async (_recipient, payload) => { sent.push(payload); },
    subscribe: () => () => {},
  };
  const signer = new RemoteSigner({ secretKey: signerKey, channel, relays });
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: clientKey, relays }));
  const accepting = signer.accept(pointer);
  signer.close();
  release();
  await expect(accepting).rejects.toThrow('acceptance closed');
  expect(sent).toHaveLength(0);
});

test('close wins a race with an asynchronous relay switch', async () => {
  const bus = new Bus();
  const { clientKey, signerKey, pointer } = bunkerSetup(bus);
  const base = bus.endpoint(getPublicKey(signerKey));
  let holdSwitch = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const channel: ConnectionChannel = {
    ...base,
    send: async (recipient, payload, published) => {
      const data = JSON.parse(payload);
      if (holdSwitch && typeof data.result === 'string' && data.result.startsWith('[')) await gate;
      await base.send(recipient, payload, published);
    },
  };
  const signer = new RemoteSigner({ secretKey: signerKey, channel, relays });
  await signer.accept(pointer);
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await client.connect(pointer);
  holdSwitch = true;
  const switching = client.switchRelays();
  await Bun.sleep(5);
  client.close();
  release();
  await expect(switching).rejects.toThrow('closed');
  expect(client.state?.status).toBe('closed');
  expect(client.state?.relays).toEqual(pointer.relays);
  signer.close();
});

test('exposes signer application capabilities', async () => {
  const bus = new Bus();
  const { signer } = bunkerSetup(bus);
  signer.handle('personal_sign', () => 'signature');
  expect(signer.methods).toEqual(['logout', 'personal_sign', 'ping', 'switch_relays']);
  signer.close();
});

test('rejects duplicate pending acceptance and consumed secrets', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  await signer.accept(pointer);
  await expect(signer.accept(pointer)).rejects.toThrow('already connecting or connected');
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await client.connect(pointer);
  await client.logout();
  await Bun.sleep(5);
  expect(signer.state?.status).toBe('closed');
  await expect(signer.accept(pointer)).rejects.toThrow('secret has already been used');
});

test('logout closes local state even when the signer send fails', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  await signer.accept(pointer);
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await client.connect(pointer);
  bus.failLogout = true;
  await expect(client.logout()).rejects.toThrow('logout failed');
  expect(client.state?.status).toBe('closed');
  expect(client.rpc).toBeUndefined();
  signer.close();
});


test('rejects a signer that changes the requested event', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  const userKey = generateSecretKey();
  signer.handle('get_public_key', () => getPublicKey(userKey));
  signer.handle('sign_event', ([template]) => {
    const event = JSON.parse(template!);
    return JSON.stringify(finalizeEvent({ ...event, content: 'changed' }, userKey));
  });
  await signer.accept(pointer);
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await client.connect(pointer);
  await expect(client.signEvent({ kind: 1, content: 'expected', tags: [], created_at: 1 }))
    .rejects.toThrow('changed the requested event');
  client.close();
  signer.close();
});


test('accepts switch_relays null as a successful no-op', async () => {
  const bus = new Bus();
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
  const base = bus.endpoint(getPublicKey(signerKey));
  const signerChannel: ConnectionChannel = {
    ...base,
    send: async (recipient, payload, published) => {
      const data = JSON.parse(payload);
      if (typeof data.result === 'string' && data.result.startsWith('[')) data.result = 'null';
      await base.send(recipient, JSON.stringify(data), published);
    },
  };
  const signer = new RemoteSigner({ secretKey: signerKey, channel: signerChannel, relays });
  await signer.accept(pointer);
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await expect(client.connect(pointer)).resolves.toMatchObject({ status: 'active' });
  client.close();
  signer.close();
});

test('invalid client metadata rejects before opening a transport subscription', async () => {
  const signerKey = generateSecretKey();
  const clientKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays, secret: 'pair-secret',
  }));
  let subscriptions = 0;
  const channel: ConnectionChannel = {
    send: async () => {},
    subscribe: () => { subscriptions++; return () => {}; },
    ready: async () => {},
  };
  const client = new NostrConnectClient({
    secretKey: clientKey,
    channel,
    metadata: { name: 'Bad', url: 'javascript:alert(1)' } as never,
  });
  await expect(client.connect(pointer)).rejects.toThrow('http(s)');
  expect(subscriptions).toBe(0);
  expect(client.rpc).toBeUndefined();
  client.close();
});

test('rejects a concurrent reverse acceptance before it can supersede the first', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const channel: ConnectionChannel = {
    ready: () => ready,
    send: async () => {},
    subscribe: () => () => {},
  };
  const signerKey = generateSecretKey();
  const signer = new RemoteSigner({ secretKey: signerKey, channel, relays });
  const pointer = parseConnectionPointer(createNostrConnectUri({
    clientSecretKey: generateSecretKey(), relays, secret: 'first-secret',
  }));
  const first = signer.accept(pointer);
  await expect(signer.accept(pointer)).rejects.toThrow('already connecting or connected');
  release();
  await first;
  expect(signer.state).toMatchObject({ status: 'active' });
  signer.close();
});

test('rejects a signed event from a different user key', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  const userKey = generateSecretKey();
  const attackerKey = generateSecretKey();
  signer.handle('get_public_key', () => getPublicKey(userKey));
  signer.handle('sign_event', ([template]) =>
    JSON.stringify(finalizeEvent(JSON.parse(template!), attackerKey)));
  await signer.accept(pointer);
  const client = new NostrConnectClient({
    secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
  });
  await client.connect(pointer);
  await expect(client.signEvent({ kind: 1, content: 'hi', tags: [], created_at: 1 }))
    .rejects.toThrow('another user');
  client.close();
  signer.close();
});

test('turns non-string handler results into an error response', async () => {
  const bus = new Bus();
  const { clientKey, signer, pointer } = bunkerSetup(bus);
  signer.handle('bad', () => 42 as unknown as string);
  await signer.accept(pointer);
  const client = new NostrConnectClient({
    secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
  });
  await client.connect(pointer);
  await expect(client.request('bad')).rejects.toThrow('handler result is invalid');
  client.close();
  signer.close();
});
