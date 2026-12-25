import { describe, expect, test } from 'bun:test';
import { type ConnectionChannel } from 'dapp-connect';
import { NostrConnectClient, RemoteSigner, createBunkerUri, createNostrConnectUri, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

type Handler = (sender: string, payload: string) => void;

class RelayBus {
  failRelaySwitches = false;
  readonly #subscriptions = new Map<string, Set<{ relays: string[]; handler: Handler }>>();

  endpoint(publicKey: string, initialRelays: string[]): ConnectionChannel {
    let relays = initialRelays.map((relay) => new URL(relay).toString());
    return {
      setRelays: (value) => { relays = value.map((relay) => new URL(relay).toString()); },
      send: async (recipient, payload, publishedRelays = relays) => {
        if (this.failRelaySwitches && JSON.parse(payload).method === 'switch_relays') {
          throw new Error('Relay switch failed');
        }
        for (const subscription of this.#subscriptions.get(recipient) ?? []) {
          if (publishedRelays.some((relay) => subscription.relays.includes(relay))) {
            subscription.handler(publicKey, payload);
          }
        }
      },
      subscribe: (handler) => {
        const subscription = { relays: [...relays], handler };
        const subscriptions = this.#subscriptions.get(publicKey) ?? new Set();
        subscriptions.add(subscription);
        this.#subscriptions.set(publicKey, subscriptions);
        return () => subscriptions.delete(subscription);
      },
    };
  }
}

const clientDefault = ['wss://client-default.example'];
const uriRelays = ['wss://uri.example'];
const signerPreferred = ['wss://signer.example'];

describe('relay-aware routing', () => {
  test('bunker client subscribes on URI relays instead of constructor relays', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new RelayBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays: uriRelays,
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey,
      channel: bus.endpoint(getPublicKey(signerKey), uriRelays),
      relays: uriRelays,
    });
    await signer.accept(pointer);
    const client = new NostrConnectClient({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey), clientDefault),
    });

    await client.connect(pointer);
    await client.ping();
    expect(await client.switchRelays()).toBe(false);

    client.close();
    signer.close();
  });

  test('bunker signer returns a correlated error for malformed connect params', async () => {
    const signerKey = generateSecretKey();
    const clientKey = generateSecretKey();
    const bus = new RelayBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays: uriRelays,
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey), uriRelays), relays: uriRelays,
    });
    await signer.accept(pointer);
    let reply = '';
    const client = bus.endpoint(getPublicKey(clientKey), uriRelays);
    client.subscribe((_sender, payload) => { reply = payload; });
    await client.send(getPublicKey(signerKey), JSON.stringify({
      id: 'bad-connect', method: 'connect', params: [getPublicKey(signerKey)], extra: true,
    }), pointer.relays);
    await Bun.sleep(10);
    expect(JSON.parse(reply)).toMatchObject({ id: 'bad-connect' });
    expect(JSON.parse(reply).error).toContain('request is invalid');
    signer.close();
  });

  test('bunker signer ignores unrelated malformed payloads', async () => {
    const signerKey = generateSecretKey();
    const clientKey = generateSecretKey();
    const bus = new RelayBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays: uriRelays,
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey), uriRelays), relays: uriRelays,
    });
    await signer.accept(pointer);
    let replies = 0;
    const client = bus.endpoint(getPublicKey(clientKey), uriRelays);
    client.subscribe(() => { replies++; });
    await client.send(getPublicKey(signerKey), JSON.stringify({ id: 'r', result: 'not-a-request' }), pointer.relays);
    await client.send(getPublicKey(signerKey), JSON.stringify({
      id: 'other', method: 'ping', params: [],
    }), pointer.relays);
    await client.send(getPublicKey(signerKey), JSON.stringify({
      id: 'connect', method: 'connect',
    }), pointer.relays);
    await client.send(getPublicKey(signerKey), JSON.stringify({
      id: 'connect-wrong', method: 'connect', params: ['someone-else'],
    }), pointer.relays);
    await client.send(getPublicKey(signerKey), 'not-json', pointer.relays);
    await Bun.sleep(10);
    expect(replies).toBe(0);
    signer.close();
  });

  test('bunker signer listens on pointer relays before switching to preferred relays', async () => {
    const signerKey = generateSecretKey();
    const bus = new RelayBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays: uriRelays, secret: 'bunker-secret',
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey,
      channel: bus.endpoint(getPublicKey(signerKey), signerPreferred),
      relays: signerPreferred,
    });
    await signer.accept(pointer);
    const clientKey = generateSecretKey();
    const client = new NostrConnectClient({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey), uriRelays),
    });
    const state = await client.connect(pointer);
    expect(state.relays).toEqual(signer.relays);
    await Bun.sleep(5);
    await client.ping();
    client.close();
    signer.close();
  });

  test('reverse flow starts on URI relays and switches both peers to signer relays', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new RelayBus();
    const pointer = parseConnectionPointer(createNostrConnectUri({
      clientSecretKey: clientKey, relays: uriRelays, secret: 'pairing-secret',
    }));
    const client = new NostrConnectClient({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey), clientDefault),
    });
    const connecting = client.connect(pointer);
    const signer = new RemoteSigner({
      secretKey: signerKey,
      channel: bus.endpoint(getPublicKey(signerKey), signerPreferred),
      relays: signerPreferred,
    });
    await signer.accept(pointer);

    const state = await connecting;
    await Bun.sleep(5);
    await client.ping();
    expect(state.relays).toEqual(signer.relays);
    expect(signer.state?.relays).toEqual(signer.relays);

    client.close();
    signer.close();
  });

  test('rejects and closes when the initial relay switch fails', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new RelayBus();
    bus.failRelaySwitches = true;
    const pointer = parseConnectionPointer(createNostrConnectUri({
      clientSecretKey: clientKey, relays: uriRelays, secret: 'pairing-secret',
    }));
    const client = new NostrConnectClient({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey), clientDefault),
    });
    const connecting = client.connect(pointer);
    const signer = new RemoteSigner({
      secretKey: signerKey,
      channel: bus.endpoint(getPublicKey(signerKey), signerPreferred),
      relays: signerPreferred,
    });
    await signer.accept(pointer);

    await expect(connecting).rejects.toThrow('Relay switch failed');
    expect(client.state?.status).toBe('closed');
    await expect(client.ping()).rejects.toThrow('Client is not connected');
    signer.close();
  });
});
