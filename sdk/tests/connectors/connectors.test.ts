import { describe, expect, test } from 'bun:test';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { NostrConnectPeer, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { createErcXConnectorUri } from 'dapp-connect/ercx';
import type { ErcXEndpoint } from '@dapp-connect/sdk/evm';
import {
  auto, ercx, ercxWalletInvite, group, link, qr,
  walletConnect as walletConnectOption, type WalletConnectAdapter,
} from '@dapp-connect/sdk';

const metadata = {
  name: 'Example', url: 'https://example.com/', image: 'https://example.com/icon.png',
};

const adapter: WalletConnectAdapter = {
  async connect(_config, input) {
    expect(input).toBe('wc:pairing');
    return { accounts: ['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb'], chainId: '0x1' };
  },
  async disconnect() {},
};

describe('SDK wallet entries wrap core', () => {
  test('both ERC-X QR entries require their own prepared invitation', async () => {
    let waits = 0;
    const endpoint = {
      createInvite: async () => 'dapp://prepared/?connect=v1',
      waitForSession: async () => { waits++; return true; },
      close: async () => {},
    } as unknown as ErcXEndpoint;
    for (const entry of [ercx, ercxWalletInvite]) {
      const connector = entry(endpoint, { authority: 'app.eth' }).createConnector();
      await expect(connector.connect()).rejects.toThrow('prepare an invitation');
      await expect(connector.connect('dapp://other/?connect=v1')).rejects.toThrow('prepare an invitation');
      const action = await connector.prepare?.();
      expect(action?.uri).toBe('dapp://prepared/?connect=v1');
      await expect(connector.connect('dapp://other/?connect=v1')).rejects.toThrow('does not match');
      await expect(connector.connect(action?.uri)).resolves.toBe(true);
    }
    expect(waits).toBe(2);
  });

  test('Nostr Connect entry prepares the core peer invite', async () => {
    const secretKey = generateSecretKey();
    const peer = new NostrConnectPeer({
      pairing: 'client', relays: ['wss://relay.example'], secretKey, metadata,
      permissions: ['eth_accounts'],
    });
    const action = await qr(peer, { kind: 'nostrconnect' }).createConnector().prepare!();
    const pointer = parseConnectionPointer(action.uri!);
    expect(action.kind).toBe('qr');
    expect(pointer.kind).toBe('nostrconnect');
    if (pointer.kind !== 'nostrconnect') throw new Error('wrong pointer');
    expect(pointer.clientPubkey).toBe(getPublicKey(secretKey));
    expect(pointer.metadata?.name).toBe('Example');
    peer.close();
  });

  test('paste entries do not create peer invitations', async () => {
    const client = new NostrConnectPeer({
      pairing: 'client', relays: ['wss://relay.example'], secretKey: generateSecretKey(),
    });
    expect(link(client, { kind: 'bunker' }).input).toBe('paste');
    expect(await link(client, { kind: 'bunker' }).createConnector().prepare!())
      .toEqual({ kind: 'paste' });
    client.close();

    const signer = new NostrConnectPeer({
      pairing: 'signer', relays: ['wss://relay.example'], secretKey: generateSecretKey(),
    });
    expect(auto(signer).input).toBe('paste');
    expect(await auto(signer).createConnector().prepare!()).toEqual({ kind: 'paste' });
    signer.close();
  });

  test('standard paste entries reject ERC-X links without fallback', async () => {
    const peer = new NostrConnectPeer({
      pairing: 'client', relays: ['wss://relay.example'], secretKey: generateSecretKey(),
    });
    const uri = createErcXConnectorUri({
      scheme: 'web3', authority: 'app.eth', role: 'dapp',
      secret: bytesToHex(generateSecretKey()),
      pubkey: getPublicKey(generateSecretKey()), relays: ['wss://relay.example'],
    });
    await expect(link(peer, { kind: 'nostrconnect' }).createConnector().connect(uri))
      .rejects.toThrow('ERC-X links require an ERC-X connector');
    await expect(auto(peer).createConnector().connect(uri))
      .rejects.toThrow('ERC-X links require an ERC-X connector');
    peer.close();
  });

  test('WalletConnect entry delegates and groups without owning session logic', async () => {
    const wallet = walletConnectOption(adapter, { metadata });
    const connector = wallet.createConnector();
    expect(await connector.prepare?.()).toEqual({ kind: 'none' });
    expect(await connector.connect('wc:pairing')).toEqual({
      accounts: ['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb'], chainId: '0x1',
    });
    const groups = group('Connect', [wallet]);
    expect(groups[0]!.groupName).toBe('Connect');
    expect(groups[0]!.wallets[0]!.kind).toBe('walletconnect');
    await connector.disconnect();
  });

  test('wallet-side WalletConnect entries accept pairing URI input', async () => {
    let received: unknown;
    const walletAdapter: WalletConnectAdapter = {
      async connect(_config, input) { received = input; return true; },
      async disconnect() {},
    };
    const wallet = walletConnectOption(walletAdapter, { metadata }, { input: 'paste' });
    const connector = wallet.createConnector();
    expect(wallet.input).toBe('paste');
    expect(await connector.prepare?.()).toEqual({ kind: 'paste' });
    await connector.connect('wc:topic@2?symKey=example');
    expect(received).toBe('wc:topic@2?symKey=example');
  });
});
