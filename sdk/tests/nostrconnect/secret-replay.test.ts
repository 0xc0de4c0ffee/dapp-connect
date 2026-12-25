import { expect, test } from 'bun:test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { RemoteSigner, type ConnectionSecretStore } from '@dapp-connect/sdk/nostrconnect';
import { NostrConnectClient } from '@dapp-connect/sdk/nostrconnect';
import { createBunkerUri, createNostrConnectUri, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import type { ConnectionChannel } from 'dapp-connect/shared';

const relays = ['wss://relay.example'];

class Bus {
  failAck = false;
  handlers = new Map<string, Set<(sender: string, payload: string) => void>>();
  endpoint(publicKey: string): ConnectionChannel {
    return {
      send: async (recipient, payload) => {
        const message = JSON.parse(payload);
        if (this.failAck && !message.method && message.result === 'pair-secret') {
          this.failAck = false;
          throw new Error('ack failed');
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

function durableStore(used = new Set<string>()): ConnectionSecretStore {
  return {
    claim: (secret) => !used.has(secret) && Boolean(used.add(secret)),
    release: (secret) => { used.delete(secret); },
  };
}

test('rejects a prior durable claim', async () => {
  const bus = new Bus();
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const signer = new RemoteSigner({
    secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    secretStore: durableStore(new Set(['pair-secret'])),
  });
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: clientKey, relays, secret: 'pair-secret' }));
  await expect(signer.accept(pointer)).rejects.toThrow('Connection secret has already been used');
});

test('retains a successful durable claim', async () => {
  const bus = new Bus();
  const used = new Set<string>();
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({ clientSecretKey: clientKey, relays, secret: 'pair-secret' }));
  const client = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  const connecting = client.connect(pointer);
  const signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    secretStore: durableStore(used) });
  await signer.accept(pointer);
  await connecting;
  expect(used.has('pair-secret')).toBe(true);
  client.close(); signer.close();
});

test('releases a failed bunker acknowledgement before retry', async () => {
  const bus = new Bus();
  const used = new Set<string>();
  const clientKey = generateSecretKey();
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays, secret: 'pair-secret' }));
  const signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    secretStore: durableStore(used) });
  await signer.accept(pointer);
  bus.failAck = true;
  const first = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  const failed = first.connect(pointer);
  for (let i = 0; i < 100 && bus.failAck; i++) await Bun.sleep(1);
  first.close();
  await expect(failed).rejects.toThrow();
  expect(used.has('pair-secret')).toBe(false);
  const retry = new NostrConnectClient({ secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)) });
  await expect(retry.connect(pointer)).resolves.toMatchObject({ status: 'active' });
  expect(used.has('pair-secret')).toBe(true);
  retry.close(); signer.close();
});

test('only one concurrent bunker request activates while claim awaits', async () => {
  const bus = new Bus();
  let releaseClaim!: () => void;
  const gate = new Promise<void>((resolve) => { releaseClaim = resolve; });
  let claims = 0;
  const signerKey = generateSecretKey();
  const signerPubkey = getPublicKey(signerKey);
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays, secret: 'pair-secret' }));
  const signer = new RemoteSigner({ secretKey: signerKey, channel: bus.endpoint(signerPubkey), relays,
    secretStore: { claim: async () => { claims++; await gate; return true; }, release: () => {} } });
  await signer.accept(pointer);
  const request = JSON.stringify({ id: 'pair', method: 'connect', params: [signerPubkey, 'pair-secret'] });
  await Promise.all([
    bus.endpoint(getPublicKey(generateSecretKey())).send(signerPubkey, request),
    bus.endpoint(getPublicKey(generateSecretKey())).send(signerPubkey, request),
  ]);
  expect(claims).toBe(1);
  releaseClaim();
  for (let i = 0; i < 100 && !signer.rpc; i++) await Bun.sleep(1);
  expect(signer.state?.status).toBe('active');
  signer.close();
});

test('a late durable claim is released after pairing timeout', async () => {
  const bus = new Bus();
  let finishClaim!: (claimed: boolean) => void;
  const claim = new Promise<boolean>((resolve) => { finishClaim = resolve; });
  const released: string[] = [];
  const signerKey = generateSecretKey();
  const signerPubkey = getPublicKey(signerKey);
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays, secret: 'pair-secret',
  }));
  const signer = new RemoteSigner({
    secretKey: signerKey, channel: bus.endpoint(signerPubkey), relays, pairingTimeoutMs: 10,
    secretStore: { claim: () => claim, release: (secret) => { released.push(secret); } },
  });
  await signer.accept(pointer);
  await bus.endpoint(getPublicKey(generateSecretKey())).send(signerPubkey,
    JSON.stringify({ id: 'pair', method: 'connect', params: [signerPubkey, 'pair-secret'] }));
  await Bun.sleep(15);
  expect(signer.rpc).toBeUndefined();
  finishClaim(true);
  await Bun.sleep(0);
  expect(released).toEqual(['pair-secret']);
  signer.close();
});

test('superseded reverse acceptance cannot close a newer signer acceptance', async () => {
  const bus = new Bus();
  const signerKey = generateSecretKey();
  const signerPubkey = getPublicKey(signerKey);
  let finishClaim!: (value: boolean) => void;
  const claim = new Promise<boolean>((resolve) => { finishClaim = resolve; });
  let started!: () => void;
  const claiming = new Promise<void>((resolve) => { started = resolve; });
  const released: string[] = [];
  const signer = new RemoteSigner({
    secretKey: signerKey, channel: bus.endpoint(signerPubkey), relays,
    secretStore: {
      claim: (secret) => {
        if (secret === 'old-secret') { started(); return claim; }
        return true;
      },
      release: (secret) => { released.push(secret); },
    },
  });
  const oldPointer = parseConnectionPointer(createNostrConnectUri({
    clientSecretKey: generateSecretKey(), relays, secret: 'old-secret',
  }));
  const old = signer.accept(oldPointer);
  await claiming;
  signer.close();
  const nextPointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays, secret: 'new-secret',
  }));
  await signer.accept(nextPointer);
  finishClaim(true);
  await expect(old).rejects.toThrow('closed');
  expect(released).toContain('old-secret');
  await expect(signer.accept(nextPointer)).rejects.toThrow('already connecting or connected');
  signer.close();
});
