import { describe, expect, test } from 'bun:test';
import { decrypt as sdkDecrypt } from '@walletconnect/utils';
import {
  WalletConnectSession,
  type WcMetadata,
  type WcProposalNamespaces,
  type WcSessionNamespaces,
} from '@dapp-connect/sdk/walletconnect';
import {
  deriveWcSymKey,
  encodeWcEnvelope,
  generateWcKeyPair,
} from '@dapp-connect/sdk/walletconnect';
import {
  LOCAL_WC_DAPP_KEY_PAIR,
  LOCAL_WC_WALLET_KEY_PAIR,
} from '@dapp-connect/sdk/walletconnect';
import { DebugRecorder, type DebugHandler } from 'dapp-connect/shared';

const address = '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
const expiry = Math.floor(Date.now() / 1_000) + 3_600;
const metadata: WcMetadata = { name: 'Dapp', description: 'Test', url: 'https://example.com', icons: [] };
const walletMetadata: WcMetadata = { ...metadata, name: 'Wallet' };
const required: WcProposalNamespaces = {
  eip155: { chains: ['eip155:1'], methods: ['personal_sign'], events: ['accountsChanged'] },
};
const approved: WcSessionNamespaces = {
  eip155: {
    accounts: [`eip155:1:${address}`],
    methods: ['personal_sign', 'eth_chainId'],
    events: ['accountsChanged'],
  },
};

function pair(debug?: DebugHandler) {
  const events: string[] = [];
  const dapp = new WalletConnectSession('dapp', {
    metadata,
    keyPair: LOCAL_WC_DAPP_KEY_PAIR,
    onEvent: (params) => { events.push(params.event.name); },
    ...(debug ? { debug } : {}),
  });
  const wallet = new WalletConnectSession('wallet', {
    metadata: walletMetadata,
    keyPair: LOCAL_WC_WALLET_KEY_PAIR,
    onRequest: async (params) => params.request.method === 'eth_chainId' ? '0x1' : '0xsigned',
    ...(debug ? { debug } : {}),
  });
  const proposal = dapp.propose(1, {
    relays: [{ protocol: 'irn' }],
    requiredNamespaces: required,
    pairingTopic: 'a'.repeat(64),
  });
  const approval = wallet.approve(proposal, 2, {
    relay: { protocol: 'irn' },
    metadata: walletMetadata,
    namespaces: approved,
    expiry,
  });
  expect(dapp.settle(approval.result, approval.settle).result).toBe(true);
  wallet.acknowledge(approval.settle.id);
  return { dapp, wallet, events };
}

describe('WalletConnect Sign session', () => {
  test('emits opt-in lifecycle diagnostics without keys or topics', () => {
    const recorder = new DebugRecorder();
    const { dapp, wallet } = pair(recorder.handler);
    dapp.close();
    wallet.close();
    const events = recorder.snapshot();
    expect(events.some((event) => event.action === 'proposal_created')).toBe(true);
    expect(events.some((event) => event.action === 'proposal_approved')).toBe(true);
    expect(events.some((event) => event.action === 'settled')).toBe(true);
    expect(events.filter((event) => event.action === 'closed')).toHaveLength(2);
    const encoded = JSON.stringify(events);
    expect(encoded).not.toContain(dapp.keyPair.privateKey);
    expect(encoded).not.toContain(dapp.keyPair.publicKey);
    expect(encoded).not.toContain(dapp.state.topic ?? 'missing-topic');
  });

  test('runs proposal, settlement, request, event, update, extend, ping, and delete', async () => {
    const { dapp, wallet, events } = pair();
    expect(dapp.state).toMatchObject({
      status: 'active', peerPublicKey: wallet.keyPair.publicKey, pairingTopic: 'a'.repeat(64),
    });
    expect(wallet.state).toMatchObject({ status: 'active', peerPublicKey: dapp.keyPair.publicKey });
    expect(dapp.state.symKey).toBe(wallet.state.symKey);
    expect(dapp.state.topic).toBe(wallet.state.topic);

    expect(await wallet.receive(dapp.request(3, {
      chainId: 'eip155:1', request: { method: 'eth_chainId' },
    }))).toEqual({ jsonrpc: '2.0', id: 3, result: '0x1' });

    expect(await dapp.receive(wallet.event(4, {
      chainId: 'eip155:1', event: { name: 'accountsChanged', data: [address] },
    }))).toEqual({ jsonrpc: '2.0', id: 4, result: true });
    expect(events).toEqual(['accountsChanged']);
    expect(() => dapp.event(40, {
      chainId: 'eip155:1', event: { name: 'accountsChanged', data: [] },
    })).toThrow('Only the wallet');

    const updated: WcSessionNamespaces = {
      eip155: { ...approved.eip155!, methods: [...approved.eip155!.methods, 'eth_accounts'] },
    };
    expect(await dapp.receive(wallet.update(5, updated))).toEqual({ jsonrpc: '2.0', id: 5, result: true });
    expect(dapp.state.namespaces?.eip155?.methods).toContain('eth_accounts');
    wallet.acknowledge(5);

    expect(await wallet.receive(dapp.extend(6, expiry + 60))).toEqual({ jsonrpc: '2.0', id: 6, result: true });
    expect(wallet.state.expiry).toBe(expiry + 60);
    dapp.acknowledge(6);
    expect(await wallet.receive(dapp.ping(7))).toEqual({ jsonrpc: '2.0', id: 7, result: true });
    expect(await wallet.receive(dapp.delete(8, { code: 6000, message: 'closed' })))
      .toEqual({ jsonrpc: '2.0', id: 8, result: true });
    expect(dapp.state.status).toBe('closed');
    expect(wallet.state.status).toBe('closed');
  });

  test('rejects type-1 envelopes from a key other than the session peer', () => {
    const { wallet } = pair();
    const attacker = generateWcKeyPair();
    const injected = encodeWcEnvelope(
      JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'wc_sessionPing', params: {} }),
      deriveWcSymKey(attacker.privateKey, wallet.keyPair.publicKey),
      attacker.publicKey,
    );
    expect(() => wallet.open(injected)).toThrow('envelope sender mismatch');

    const peerEnvelope = encodeWcEnvelope(
      JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'wc_sessionPing', params: {} }),
      wallet.state.symKey!,
      wallet.state.peerPublicKey!,
    );
    expect(wallet.open(peerEnvelope)).toMatchObject({ id: 13 });
  });

  test('seals and opens session messages with the derived WC key', async () => {
    const { dapp, wallet } = pair();
    const request = dapp.request(9, { chainId: 'eip155:1', request: { method: 'eth_chainId' } });
    const sealed = dapp.seal(request);
    expect(sdkDecrypt({ symKey: dapp.state.symKey!, encoded: sealed })).toBe(JSON.stringify(request));
    const response = await wallet.receive(wallet.open(sealed));
    const sealedResponse = wallet.seal(response);
    expect(dapp.open(sealedResponse)).toEqual(response);
    expect(sdkDecrypt({ symKey: wallet.state.symKey!, encoded: sealedResponse }))
      .toBe(JSON.stringify(response));
  });

  test('delete transitions can seal and open the request and acknowledgement', async () => {
    const { dapp, wallet } = pair();
    const request = dapp.delete(90, { code: 6000, message: 'closed' });
    expect(dapp.state.status).toBe('closed');
    const sealed = dapp.seal(request);
    const received = wallet.open(sealed);
    const reply = await wallet.receive(received);
    expect(reply).toEqual({ jsonrpc: '2.0', id: 90, result: true });
    const sealedReply = wallet.seal(reply);
    expect(dapp.open(sealedReply)).toEqual(reply);
    dapp.acknowledge(90);
    expect(() => dapp.seal(request)).toThrow('Session is not active');
  });

  test('expired sessions cannot seal or open envelopes and failed delete leaves no flag', async () => {
    const { dapp, wallet } = pair();
    const beforeExpiry = dapp.seal(dapp.ping(92));
    await wallet.receive(wallet.open(beforeExpiry));
    dapp.extend(93, expiry + 60);
    expect(() => dapp.delete(94, { code: 6000, message: 'closed' })).toThrow('still pending');
    const realNow = Date.now;
    Date.now = () => realNow() + (expiry + 120) * 1_000;
    try {
      expect(() => dapp.seal(dapp.delete(95, { code: 6000, message: 'closed' }))).toThrow('expired');
      expect(() => wallet.open(beforeExpiry)).toThrow('expired');
      expect(dapp.state.status).toBe('closed');
      expect(wallet.state.status).toBe('closed');
      expect(() => dapp.seal(dapp.ping(96))).toThrow('not active');
    } finally {
      Date.now = realNow;
    }
  });

  test('wallet approval binds the relay to the proposal relay list', () => {
    const dapp = new WalletConnectSession('dapp', { metadata });
    const wallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    const proposal = dapp.propose(91, {
      relays: [{ protocol: 'irn' }], requiredNamespaces: required,
    });
    expect(() => wallet.approve(proposal, 92, {
      relay: { protocol: 'irn', data: 'wss://attacker.example' },
      metadata: walletMetadata,
      namespaces: approved,
      expiry,
    })).toThrow('relay does not match the proposal');
  });

  test('acknowledges approval by the settlement request ID', () => {
    const dapp = new WalletConnectSession('dapp', { metadata });
    const wallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    const proposal = dapp.propose(70, {
      relays: [{ protocol: 'irn' }], requiredNamespaces: required,
    });
    const approval = wallet.approve(proposal, 71, {
      relay: { protocol: 'irn' }, metadata: walletMetadata, namespaces: approved, expiry,
    });
    expect(approval.settle.id).toBe(71);
    dapp.settle(approval.result, approval.settle);

    wallet.acknowledge(proposal.id);
    expect(() => wallet.update(72, {
      eip155: { ...approved.eip155!, methods: [...approved.eip155!.methods, 'eth_accounts'] },
    })).toThrow('still pending');

    wallet.acknowledge(approval.settle.id);
    expect(() => wallet.update(72, {
      eip155: { ...approved.eip155!, methods: [...approved.eip155!.methods, 'eth_accounts'] },
    })).not.toThrow();
  });

  test('can roll back staged update, extend, delete, and approval state', () => {
    const { dapp, wallet } = pair();
    const methods = wallet.state.namespaces!.eip155!.methods;
    wallet.update(30, {
      eip155: { ...approved.eip155!, methods: [...methods, 'eth_accounts'] },
    });
    expect(wallet.state.namespaces!.eip155!.methods).toContain('eth_accounts');
    wallet.reject(30);
    expect(wallet.state.namespaces!.eip155!.methods).toEqual(methods);

    const oldExpiry = dapp.state.expiry;
    dapp.extend(31, expiry + 120);
    expect(dapp.state.expiry).toBe(expiry + 120);
    dapp.reject(31);
    expect(dapp.state.expiry).toBe(oldExpiry);

    dapp.delete(32, { code: 6000, message: 'close' });
    expect(dapp.state.status).toBe('closed');
    dapp.reject(32);
    expect(dapp.state.status).toBe('active');

    const pendingWallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    const proposal = new WalletConnectSession('dapp', { metadata }).propose(33, {
      relays: [{ protocol: 'irn' }], requiredNamespaces: required,
    });
    const approval = pendingWallet.approve(proposal, 34, {
      relay: { protocol: 'irn' }, metadata: walletMetadata, namespaces: approved, expiry,
    });
    expect(pendingWallet.state.status).toBe('active');
    pendingWallet.reject(approval.settle.id);
    expect(pendingWallet.state.status).toBe('idle');
    wallet.close();
  });

  test('serializes state transitions so an older rejection cannot undo a newer change', () => {
    const { dapp } = pair();
    const methods = dapp.state.namespaces!.eip155!.methods;
    const oldExpiry = dapp.state.expiry;
    dapp.extend(40, expiry + 120);
    expect(() => dapp.extend(41, expiry + 240)).toThrow('still pending');
    expect(dapp.state.expiry).toBe(expiry + 120);

    dapp.reject(40);
    expect(dapp.state.expiry).toBe(oldExpiry);
    dapp.extend(41, expiry + 240);
    dapp.acknowledge(41);
    expect(dapp.state.expiry).toBe(expiry + 240);
    expect(dapp.state.namespaces!.eip155!.methods).toEqual(methods);
  });

  test('peer delete clears a staged transition so a late rejection cannot reopen', async () => {
    const { dapp, wallet } = pair();
    wallet.update(50, {
      eip155: {
        ...approved.eip155!,
        methods: [...approved.eip155!.methods, 'eth_accounts'],
      },
    });
    expect(await wallet.receive(dapp.delete(51, { code: 6000, message: 'close' })))
      .toEqual({ jsonrpc: '2.0', id: 51, result: true });
    wallet.reject(50);
    expect(wallet.state.status).toBe('closed');
  });

  test('rejects a peer transition while a local transition is pending', async () => {
    const { dapp, wallet } = pair();
    const oldExpiry = wallet.state.expiry;
    wallet.update(60, {
      eip155: {
        ...approved.eip155!,
        methods: [...approved.eip155!.methods, 'eth_accounts'],
      },
    });
    expect(await wallet.receive(dapp.extend(61, expiry + 60))).toMatchObject({
      id: 61, error: { code: 5000 },
    });
    expect(wallet.state.expiry).toBe(oldExpiry);
    wallet.reject(60);
    dapp.reject(61);
    expect(wallet.state.expiry).toBe(oldExpiry);
  });

  test('invalid transition IDs leave state and pending operations unchanged', () => {
    const { dapp, wallet } = pair();
    const before = wallet.state;
    const methods = before.namespaces!.eip155!.methods;
    expect(() => wallet.extend(-1, expiry + 60)).toThrow('request ID is invalid');
    expect(() => wallet.update(-2, {
      eip155: { ...approved.eip155!, methods: [...methods, 'eth_accounts'] },
    })).toThrow('request ID is invalid');
    expect(() => dapp.delete(-3, { code: 6000, message: 'close' })).toThrow('request ID is invalid');
    expect(wallet.state).toEqual(before);
    expect(dapp.state.status).toBe('active');

    wallet.extend(42, expiry + 60);
    wallet.acknowledge(42);
    expect(wallet.state.expiry).toBe(expiry + 60);
  });

  test('rejects a settlement relay that differs from the proposal response', () => {
    const dapp = new WalletConnectSession('dapp', { metadata });
    const wallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    const proposal = dapp.propose(20, {
      relays: [{ protocol: 'irn', data: 'wss://proposed.example' }],
      requiredNamespaces: required,
    });
    const approval = wallet.approve(proposal, 21, {
      relay: { protocol: 'irn', data: 'wss://proposed.example' },
      metadata: walletMetadata,
      namespaces: approved,
      expiry,
    });
    expect(() => dapp.settle(approval.result, {
      ...approval.settle,
      params: { ...approval.settle.params, relay: { protocol: 'irn', data: 'wss://other.example' } },
    })).toThrow('relay');
  });

  test('rejects unauthorized and malformed session traffic', async () => {
    const { dapp, wallet } = pair();
    expect(() => dapp.request(10, {
      chainId: 'eip155:1', request: { method: 'eth_sendTransaction' },
    })).toThrow('not authorized');

    expect(await wallet.receive({
      jsonrpc: '2.0', id: 11, method: 'wc_sessionRequest',
      params: { chainId: 'eip155:1', request: { method: 'eth_chainId', params: 'bad' } },
    })).toMatchObject({ id: 11, error: { code: 5000 } });

    expect(await dapp.receive({
      jsonrpc: '2.0', id: 12, method: 'wc_sessionUpdate',
      params: { namespaces: { eip155: { accounts: [], methods: [], events: [] } } },
    })).toMatchObject({ id: 12, error: { code: 5000 } });

    expect(await dapp.receive({ jsonrpc: '2.0', id: 'bad', method: 'wc_sessionPing', params: {} }))
      .toMatchObject({ id: 0, error: { code: 5000 } });
  });

  test('rejects a WalletConnect key pair whose public key does not match', () => {
    const keyPair = generateWcKeyPair();
    expect(() => new WalletConnectSession('dapp', {
      metadata,
      keyPair: { ...keyPair, publicKey: 'f'.repeat(64) },
    })).toThrow('does not match private key');
  });

  test('rejects chain-specific namespace keys with mismatched chains or accounts', () => {
    const dapp = new WalletConnectSession('dapp', { metadata });
    const wallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    expect(() => dapp.propose(80, {
      relays: [{ protocol: 'irn' }],
      requiredNamespaces: {
        'eip155:1': { chains: ['eip155:10'], methods: ['personal_sign'], events: [] },
      },
    })).toThrow('Chain does not match namespace');
    const proposal = dapp.propose(81, {
      relays: [{ protocol: 'irn' }],
      requiredNamespaces: {
        'eip155:1': { methods: ['personal_sign'], events: [] },
      },
    });
    expect(() => wallet.approve(proposal, 82, {
      relay: { protocol: 'irn' }, metadata: walletMetadata, expiry,
      namespaces: {
        'eip155:1': {
          accounts: [`eip155:10:${address}`], methods: ['personal_sign'], events: [],
        },
      },
    })).toThrow('Account does not match namespace');
  });

  test('rejects proposals that do not cover required chains and methods', () => {
    const wallet = new WalletConnectSession('wallet', { metadata: walletMetadata });
    const dapp = new WalletConnectSession('dapp', { metadata });
    const proposal = dapp.propose(20, { relays: [{ protocol: 'irn' }], requiredNamespaces: required });
    expect(() => wallet.approve(proposal, 21, {
      relay: { protocol: 'irn' }, metadata: walletMetadata,
      namespaces: { eip155: { accounts: [`eip155:10:${address}`], methods: ['personal_sign'], events: ['accountsChanged'] } },
      expiry,
    })).toThrow('Approved accounts do not satisfy');
    expect(() => wallet.approve(proposal, 21, {
      relay: { protocol: 'irn' }, metadata: walletMetadata,
      namespaces: { eip155: { accounts: [`eip155:1:${address}`], methods: ['eth_chainId'], events: [] } },
      expiry,
    })).toThrow('does not satisfy');
  });
});
