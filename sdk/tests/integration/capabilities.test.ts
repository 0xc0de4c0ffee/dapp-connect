import { expect, test } from 'bun:test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { createBunkerUri, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import type { ConnectionChannel } from 'dapp-connect/shared';
import { DappConnect } from '@dapp-connect/sdk/evm';
import { DappConnectWallet } from '@dapp-connect/sdk/evm';

class Bus {
  handlers = new Map<string, Set<(sender: string, payload: string) => void>>();
  endpoint(publicKey: string): ConnectionChannel {
    return {
      send: async (recipient, payload) => {
        for (const handler of this.handlers.get(recipient) ?? []) handler(publicKey, payload);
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

test('capabilities negotiate the symmetric method set and restrict requests', async () => {
  const bus = new Bus();
  const relays = ['wss://relay.example'];
  const signerKey = generateSecretKey();
  const clientKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
  const wallet = new DappConnectWallet({
    secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
  });
  wallet.handleEvm('eth_chainId', () => '0x1');
  await wallet.accept(pointer);
  expect(wallet.capabilities()).toContain('eth_chainId');
  expect(wallet.capabilities()).toContain('capabilities');

  const dapp = new DappConnect({
    secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
  });
  await dapp.connect(pointer);

  const report = await dapp.client.negotiate();
  expect(report.local).toContain('capabilities');
  expect(report.remote).toContain('eth_chainId');
  expect(report.remote).toContain('capabilities');
  expect(dapp.client.remoteCapabilities()).toEqual(report.remote);

  expect(await dapp.request({ method: 'eth_chainId' })).toBe('0x1');
  await expect(dapp.client.request('eth_accounts')).rejects.toThrow('not agreed');
  // The handshake method stays available after negotiation.
  expect((await dapp.client.request('capabilities')).includes('eth_chainId')).toBe(true);

  dapp.close();
  wallet.close();
});

test('capabilities rejects reserved handler registration', () => {
  const signerKey = generateSecretKey();
  const wallet = new DappConnectWallet({
    secretKey: signerKey, channel: { send: async () => {}, subscribe: () => () => {} }, relays: ['wss://relay.example'],
  });
  expect(() => wallet.handle('capabilities', () => 'x')).toThrow('reserved');
});
