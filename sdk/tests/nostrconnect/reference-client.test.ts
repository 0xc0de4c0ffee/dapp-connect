import { expect, test } from 'bun:test';
import { finalizeEvent, getPublicKey, nip44, verifyEvent } from 'nostr-tools';
import { BunkerSigner } from 'nostr-tools/nip46';
import type { SimplePool } from 'nostr-tools/pool';
import { type ConnectionChannel } from 'dapp-connect';
import { Nip46AuthError, RemoteSigner, createBunkerUri, generateSecretKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

const relays = ['wss://relay.example'];

class Bus {
  handlers = new Map<string, Set<(sender: string, payload: string) => void>>();
  endpoint(pubkey: string): ConnectionChannel {
    return {
      send: async (recipient, payload) => {
        for (const handler of [...(this.handlers.get(recipient) ?? [])]) handler(pubkey, payload);
      },
      subscribe: (handler) => {
        const handlers = this.handlers.get(pubkey) ?? new Set();
        handlers.add(handler);
        this.handlers.set(pubkey, handlers);
        return () => handlers.delete(handler);
      },
    };
  }
}

test('unmodified nostr-tools BunkerSigner interoperates in direct mode', async () => {
  const bus = new Bus();
  const signerKey = generateSecretKey();
  const userKey = generateSecretKey();
  const clientKey = generateSecretKey();
  const signerPubkey = getPublicKey(signerKey);
  const clientPubkey = getPublicKey(clientKey);
  const signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(signerPubkey), relays });
  signer.handle('get_public_key', () => getPublicKey(userKey));
  signer.handle('sign_event', ([template]) => JSON.stringify(finalizeEvent(JSON.parse(template!), userKey)));
  let authId = '';
  signer.handle('interactive', (_params, { id }) => {
    authId = id;
    throw new Nip46AuthError('https://auth.example');
  });
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
  await signer.accept(pointer);

  const clientTransport = bus.endpoint(clientPubkey);
  const pool = {
    publish: (_relays: string[], event: any) => {
      if (!verifyEvent(event)) return [Promise.reject(new Error('invalid event'))];
      const key = nip44.v2.utils.getConversationKey(clientKey, signerPubkey);
      const plaintext = nip44.v2.decrypt(event.content, key);
      void clientTransport.send(signerPubkey, plaintext);
      return [Promise.resolve('ok')];
    },
    subscribe: (_relays: string[], _filter: unknown, params: any) => {
      const unsubscribe = clientTransport.subscribe((_sender, payload) => {
        const key = nip44.v2.utils.getConversationKey(signerKey, clientPubkey);
        params.onevent({
          id: 'event', pubkey: signerPubkey, kind: 24_133, created_at: 1, tags: [['p', clientPubkey]],
          content: nip44.v2.encrypt(payload, key), sig: '',
        });
      });
      return { close: unsubscribe };
    },
  } as unknown as SimplePool;

  let authUrl = '';
  const reference = BunkerSigner.fromBunker(clientKey, { pubkey: signerPubkey, relays, secret: null }, {
    pool,
    onauth: (url) => {
      authUrl = url;
      void signer.respond(authId, 'authenticated');
    },
  });
  await reference.connect({ name: 'reference client' });
  await reference.ping();
  expect(await reference.getPublicKey()).toBe(getPublicKey(userKey));
  const signed = await reference.signEvent({ kind: 1, content: 'hello', tags: [], created_at: 1 });
  expect(verifyEvent(signed)).toBe(true);
  await expect(reference.sendRequest('missing', [])).rejects.toBe('Unknown method: missing');
  await expect(reference.sendRequest('interactive', [])).resolves.toBe('authenticated');
  expect(authUrl).toBe('https://auth.example');
  expect(await reference.switchRelays()).toBe(true);
  await reference.logout();
  await Bun.sleep(5);
  expect(signer.state?.status).toBe('closed');
  signer.close();
});
