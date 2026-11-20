import { describe, expect, test } from 'bun:test';
import { NostrConnectClient, RemoteSigner, createBunkerUri, createNostrConnectUri, Nip46AuthError, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { TestBus } from '../support/bus.ts';

const relays = ['wss://relay.example'];

describe('NIP-46 connections', () => {
  test('parses standard bunker and nostrconnect URIs as direct NIP-46', () => {
    const signer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: generateSecretKey(), relays,
    }));
    const client = parseConnectionPointer(createNostrConnectUri({
      clientSecretKey: generateSecretKey(), relays,
    }));
    expect(signer).toMatchObject({ kind: 'bunker', scheme: 'bunker' });
    expect(client).toMatchObject({ kind: 'nostrconnect', scheme: 'nostrconnect' });
    expect(signer).not.toHaveProperty('giftWrap');
    expect(signer).not.toHaveProperty('compression');
    expect(client).not.toHaveProperty('giftWrap');
    expect(client).not.toHaveProperty('compression');
  });

  test('connects through bunker:// and supports standard RPC methods', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new TestBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays, secret: 'one-time',
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    signer.handle('get_public_key', () => getPublicKey(generateSecretKey()));
    signer.handle('double', ([value]) => String(Number(value) * 2));
    await signer.accept(pointer);
    const client = new NostrConnectClient({
      secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)), permissions: ['ping'],
    });
    const state = await client.connect(pointer);
    expect(state.clientPubkey).toBe(getPublicKey(clientKey));
    expect(state.remoteSignerPubkey).toBe(getPublicKey(signerKey));
    expect(signer.state?.permissions).toEqual(['ping']);
    await client.ping();
    expect(await client.request('double', ['4'])).toBe('8');
    await expect(client.request('missing')).rejects.toThrow('Unknown method: missing');
    await client.logout();
    expect(client.state?.status).toBe('closed');
  });

  test('discovers the signer and validates the secret through nostrconnect://', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new TestBus();
    const pointer = parseConnectionPointer(createNostrConnectUri({
      clientSecretKey: clientKey, relays, secret: 'pairing-secret',
      permissions: ['sign_event:1'], metadata: { name: 'Example client' },
    }));
    const client = new NostrConnectClient({
      secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
    });
    const connecting = client.connect(pointer);
    await Bun.sleep(5);
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    await signer.accept(pointer);
    const state = await connecting;
    expect(state.remoteSignerPubkey).toBe(getPublicKey(signerKey));
    expect(state.permissions).toEqual(['sign_event:1']);
    expect(signer.state?.metadata?.name).toBe('Example client');
    client.close();
    signer.close();
  });

  test('keeps a request pending through auth_url until the final response', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new TestBus();
    const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    let requestId = '';
    const userPubkey = getPublicKey(generateSecretKey());
    signer.handle('get_public_key', (_params, { id }) => {
      requestId = id;
      throw new Nip46AuthError('https://auth.example');
    });
    await signer.accept(pointer);
    const client = new NostrConnectClient({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey)),
      onAuthUrl: (url) => {
        expect(url).toBe('https://auth.example');
        void signer.respond(requestId, userPubkey);
      },
    });
    await client.connect(pointer);
    expect(await client.getPublicKey()).toBe(userPubkey);
    client.close();
    signer.close();
  });

  test('rejects a bunker secret mismatch', async () => {
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const bus = new TestBus();
    const pointer = parseConnectionPointer(createBunkerUri({
      remoteSignerSecretKey: signerKey, relays, secret: 'expected',
    }));
    const signer = new RemoteSigner({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    await signer.accept(pointer);
    const client = new NostrConnectClient({
      secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
    });
    await expect(client.connect({ ...pointer, secret: 'wrong' } as never)).rejects.toThrow('secret mismatch');
    client.close();
    signer.close();
  });
});
