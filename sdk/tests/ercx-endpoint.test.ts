import { expect, test } from 'bun:test';
import { parseErcXConnectorUri } from 'dapp-connect/ercx';
import type { SimplePool } from 'nostr-tools/pool';
import { ErcXDappConnect, ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';

function readyPool(): SimplePool {
  return {
    publish: (relays: string[]) => relays.map(() => Promise.resolve('accepted')),
    subscribeMany: (_relays: string[], _filter: unknown, params: { oneose(): void }) => {
      queueMicrotask(() => params.oneose());
      return { close() {} };
    },
  } as unknown as SimplePool;
}

test('SDK signer creates a whisper invitation and dapp cannot impersonate its direction', async () => {
  const dapp = new ErcXDappConnect({
    relays: ['wss://relay.example'], profile: 'whisper', pool: readyPool(),
  });
  const wallet = new ErcXDappConnectWallet({
    relays: ['wss://relay.example'], profile: 'whisper', pool: readyPool(),
  });
  try {
    const walletInvite = await wallet.createInvite({ authority: 'wallet.eth' });
    expect(parseErcXConnectorUri(walletInvite).scheme).toBe('whisper');
    expect(dapp.session.profile).toBe('whisper');
    expect(wallet.session.profile).toBe('whisper');
    await expect(dapp.createInvite({ authority: 'app.eth' })).rejects.toThrow('direction');
    await expect(wallet.accept(walletInvite)).rejects.toThrow('direction');
  } finally {
    await dapp.close();
    await wallet.close();
  }
});

test('SDK exposes dapp profile without converting a whisper endpoint to EVM', async () => {
  const dapp = new ErcXDappConnect({
    relays: ['wss://relay.example'], profile: 'dapp', pool: readyPool(),
  });
  const wallet = new ErcXDappConnectWallet({
    relays: ['wss://relay.example'], profile: 'dapp', pool: readyPool(),
  });
  try {
    const invite = await dapp.createInvite({ authority: 'app.eth' });
    expect(parseErcXConnectorUri(invite).scheme).toBe('dapp');
    expect(wallet.session.profile).toBe('dapp');
    expect(dapp.capabilities()).toContain('session_event');
    await expect(wallet.createInvite({ authority: 'wallet.eth' })).rejects.toThrow('direction');
    await expect(dapp.accept(invite)).rejects.toThrow('direction');
    await expect(wallet.createInvite({ authority: 'wallet.eth', scheme: 'whisper' }))
      .rejects.toThrow('scheme');
  } finally {
    await dapp.close();
    await wallet.close();
  }
});

test('ERC-X SDK endpoints expose the plaintext payload limit', async () => {
  const endpoint = new ErcXDappConnect({
    relays: ['wss://relay.example'], pool: readyPool(), maxJsonBytes: 4_096,
  });
  expect(endpoint.transport.maxJsonBytes).toBe(4_096);
  await endpoint.close();
});

test('ERC-X SDK endpoints reject a per-invite profile mismatch', async () => {
  const endpoint = new ErcXDappConnect({
    relays: ['wss://relay.example'], pool: readyPool(),
  });
  try {
    await expect(endpoint.createInvite({ authority: 'app.eth', scheme: 'dapp' }))
      .rejects.toThrow('scheme');
  } finally {
    await endpoint.close();
  }
});

test('ERC-X SDK endpoints forward session options, invite expiry, and state getters', async () => {
  const endpoint = new ErcXDappConnect({
    relays: ['wss://relay.example'],
    pool: readyPool(),
    connectTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
  });
  try {
    expect(endpoint.publicKey).toBe(endpoint.session.publicKey);
    expect(endpoint.relays).toEqual(['wss://relay.example/']);
    expect(endpoint.selectedInbound).toEqual([]);
    expect(endpoint.selectedOutbound).toEqual([]);
    const invite = await endpoint.createInvite({
      authority: 'app.eth',
      expiry: 1_900_000_000,
    });
    expect(parseErcXConnectorUri(invite).expiry).toBe(1_900_000_000);
  } finally {
    await endpoint.close();
  }
});
