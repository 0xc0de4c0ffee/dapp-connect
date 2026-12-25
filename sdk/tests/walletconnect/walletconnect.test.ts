import { describe, expect, test } from 'bun:test';
import {
  decrypt as sdkDecrypt,
  deriveSymKey as sdkDeriveSymKey,
  encrypt as sdkEncrypt,
  generateKeyPair as sdkGenerateKeyPair,
  hashKey as sdkHashKey,
  parseUri as sdkParseUri,
} from '@walletconnect/utils';
import { DappConnect } from '@dapp-connect/sdk/evm';
import { DappConnectWallet } from '@dapp-connect/sdk/evm';
import { createBunkerUri, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { TestBus } from '../support/bus.ts';
import {
  WalletConnect,
  decodeWcEnvelope,
  decodeWcEnvelopeWithKey,
  deriveWcSymKey,
  encodeWcEnvelope,
  formatWcUri,
  generateWcKeyPair,
  isWcPairingExpired,
  parseCaip10,
  parseCaip2,
  parseWcUri,
  wcRequest,
  wcTopic,
} from '@dapp-connect/sdk/walletconnect';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';

describe('DappConnect over Nostr Connect', () => {
  test('connects through bunker and carries validated Ethereum provider requests', async () => {
    const bus = new TestBus();
    const relays = ['wss://relay.example'];
    const clientKey = generateSecretKey();
    const signerKey = generateSecretKey();
    const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
    const wallet = new DappConnectWallet({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    const address = '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
    let switched = '';
    const bytecode = '0x' + '60'.repeat(100_000);
    wallet.handleEvm('eth_accounts', () => [address]);
    wallet.handleEvm('eth_chainId', () => '0x1');
    wallet.handleEvm('eth_getCode', () => bytecode);
    wallet.handleEvm('personal_sign', (params) => {
      const [message] = params as [string];
      return `0x${message.length.toString(16)}`;
    });
    wallet.handleEvm('wallet_switchEthereumChain', (params) => {
      switched = (params as [{ chainId: string }])[0].chainId;
      return null;
    });
    await wallet.accept(pointer);

    const dapp = new DappConnect({
      secretKey: clientKey,
      channel: bus.endpoint(getPublicKey(clientKey)),
      permissions: [
        'eth_accounts', 'eth_chainId', 'eth_getCode', 'personal_sign',
        'wallet_switchEthereumChain:eip155:1',
      ],
    });
    await dapp.connect(pointer);

    expect(await dapp.accounts()).toEqual([address]);
    expect(await dapp.chainId()).toBe('0x1');
    expect(await dapp.request({ method: 'eth_accounts' }, { chainId: '0x1' })).toEqual([address]);
    await expect(dapp.request({ method: 'eth_accounts' }, { chainId: '0x89' }))
      .rejects.toMatchObject({ code: 4901 });
    expect(await dapp.request({ method: 'eth_getCode', params: [address, 'latest'] })).toBe(bytecode);
    const largeMessage = `0x${bytesToHex(randomBytes(60_000))}`;
    expect(await dapp.request<string>({
      method: 'personal_sign', params: [largeMessage, address],
    })).toBe(`0x${largeMessage.length.toString(16)}`);
    await dapp.switchChain('0xa');
    expect(switched).toBe('0xa');
    expect(dapp.state).toMatchObject({ status: 'active', relays: ['wss://relay.example/'] });
    expect(wallet.methods).toEqual([
      'eth_accounts', 'eth_chainId', 'eth_getCode', 'logout', 'personal_sign',
      'ping', 'switch_relays', 'wallet_switchEthereumChain',
    ]);
    await expect(dapp.client.request('eth_accounts')).rejects.toThrow('must contain one JSON params value');
    await expect(dapp.request({ method: 'bad method' })).rejects.toThrow('method is invalid');
    await expect(dapp.switchChain('10')).rejects.toThrow('chain ID is invalid');
    dapp.close();
    wallet.close();
  });

  test('wallet and dapp states are local snapshots', async () => {
    const bus = new TestBus();
    const relays = ['wss://relay.example'];
    const signerKey = generateSecretKey();
    const clientKey = generateSecretKey();
    const pointer = parseConnectionPointer(createBunkerUri({ remoteSignerSecretKey: signerKey, relays }));
    const wallet = new DappConnectWallet({
      secretKey: signerKey, channel: bus.endpoint(getPublicKey(signerKey)), relays,
    });
    await wallet.accept(pointer);
    const dapp = new DappConnect({
      secretKey: clientKey, channel: bus.endpoint(getPublicKey(clientKey)),
    });
    await dapp.connect(pointer);
    const state = dapp.state!;
    state.relays.push('wss://mutated.example');
    expect(dapp.state?.relays).toEqual(['wss://relay.example/']);
    dapp.close();
    wallet.close();
  });
});

describe('WalletConnect compatibility', () => {
  test('derives matching SDK keys/topics and opens type 0/1 envelopes', () => {
    const ours = generateWcKeyPair();
    const theirs = sdkGenerateKeyPair();
    const symKey = deriveWcSymKey(ours.privateKey, theirs.publicKey);
    expect(symKey).toBe(sdkDeriveSymKey(ours.privateKey, theirs.publicKey));
    expect(deriveWcSymKey(theirs.privateKey, ours.publicKey)).toBe(symKey);
    expect(wcTopic(symKey)).toBe(sdkHashKey(symKey));

    const type0 = encodeWcEnvelope('hello', symKey);
    expect(decodeWcEnvelope(type0, symKey)).toBe('hello');
    expect(sdkDecrypt({ symKey, encoded: type0 })).toBe('hello');
    const sdkType0 = sdkEncrypt({ symKey, message: 'sdk' });
    expect(decodeWcEnvelope(sdkType0, symKey)).toBe('sdk');

    const type1 = encodeWcEnvelope('key agreement', symKey, ours.publicKey);
    expect(decodeWcEnvelopeWithKey(type1, theirs.privateKey)).toBe('key agreement');
  });

  test('round-trips maximum-sized type-1 envelopes that include the sender key', () => {
    const sender = generateWcKeyPair();
    const recipient = generateWcKeyPair();
    const symKey = deriveWcSymKey(sender.privateKey, recipient.publicKey);
    const message = 'x'.repeat(1_048_576);
    const encoded = encodeWcEnvelope(message, symKey, sender.publicKey);
    expect(decodeWcEnvelopeWithKey(encoded, recipient.privateKey)).toBe(message);
  });

  test('round-trips standard wc: pairing URIs', () => {
    const uri = formatWcUri({ expiryTimestamp: 2_000_000_000 });
    const ours = parseWcUri(uri);
    const sdk = sdkParseUri(uri);
    expect(ours.topic).toBe(sdk.topic);
    expect(ours.symKey).toBe(sdk.symKey);
    expect(ours.relay.protocol).toBe('irn');
    expect(isWcPairingExpired(ours, 1_999_999_999)).toBe(false);
    expect(() => parseWcUri(`${uri}&symKey=${'a'.repeat(64)}`)).toThrow('duplicate symKey');
    expect(() => formatWcUri({ relay: { protocol: 'bad protocol' } })).toThrow('URI parameters');
    expect(() => formatWcUri({ methods: [['']] })).toThrow('methods');
    expect(() => formatWcUri({ methods: [['wc_sessionPropose', '']] })).toThrow('methods');
  });

  test('owns CAIP session identifiers and rejects malformed ones', () => {
    expect(parseCaip2('eip155:1')).toEqual({ namespace: 'eip155', reference: '1' });
    expect(parseCaip10('eip155:1:0xabc')).toEqual({ chainId: 'eip155:1', address: '0xabc' });
    expect(() => parseCaip2('1')).toThrow('CAIP-2');
    expect(() => parseCaip10('eip155:1:')).toThrow('CAIP-10');
  });

  test('forwards only validated WC EVM requests into an EVM requester', async () => {
    const calls: unknown[] = [];
    const adapter = new WalletConnect({
      request: async (request) => {
        calls.push(request);
        return '0xsigned';
      },
    });
    const request = wcRequest(7, 'wc_sessionRequest', {
      chainId: 'eip155:1',
      request: { method: 'personal_sign', params: ['0x6869', '0xabc'] },
    });
    expect(await adapter.forward(request)).toEqual({ jsonrpc: '2.0', id: 7, result: '0xsigned' });
    expect(calls).toEqual([{ method: 'personal_sign', params: ['0x6869', '0xabc'] }]);
    expect(await adapter.forward({ ...request, params: { ...request.params, chainId: 'solana:mainnet' } }))
      .toMatchObject({ error: { code: -32602, message: 'WalletConnect chain is not EVM' } });
    expect(await adapter.forward({ ...request, method: 'sessionRequest' }))
      .toMatchObject({ error: { code: -32602 } });
  });

  test('binds EVM chain context and enforces request expiry', async () => {
    const calls: Array<{ request: unknown; options: unknown }> = [];
    const requester = {
      request: async (request: unknown, options: unknown) => {
        calls.push({ request, options });
        return '0x1';
      },
    };
    const adapter = new WalletConnect(requester);
    const future = Math.floor(Date.now() / 1_000) + 600;
    expect(await adapter.forward(wcRequest(20, 'wc_sessionRequest', {
      chainId: 'eip155:137', request: { method: 'eth_chainId', expiry: future },
    }))).toEqual({ jsonrpc: '2.0', id: 20, result: '0x1' });
    expect(calls).toEqual([{
      request: { method: 'eth_chainId' }, options: { chainId: '0x89' },
    }]);
    expect(await adapter.forward(wcRequest(21, 'wc_sessionRequest', {
      chainId: 'eip155:1', request: { method: 'eth_chainId', expiry: 1 },
    }))).toMatchObject({ id: 21, error: { code: -32603, message: 'WalletConnect request expiry is invalid' } });
    expect(await adapter.forward(wcRequest(22, 'wc_sessionRequest', {
      chainId: 'eip155:01', request: { method: 'eth_chainId' },
    }))).toMatchObject({ id: 22, error: { code: -32602 } });
  });

  test('handles an encoded WC session request and encrypted response', async () => {
    const symKey = deriveWcSymKey(generateWcKeyPair().privateKey, generateWcKeyPair().publicKey);
    const adapter = new WalletConnect({
      request: async (request) => request.method === 'eth_chainId' ? '0x1' : 'unexpected',
    });
    const request = wcRequest(11, 'wc_sessionRequest', {
      chainId: 'eip155:1', request: { method: 'eth_chainId' },
    });
    const encoded = encodeWcEnvelope(JSON.stringify(request), symKey);
    expect(sdkDecrypt({ symKey, encoded })).toBe(JSON.stringify(request));
    const response = await adapter.handleEncoded(encoded, symKey);
    expect(JSON.parse(decodeWcEnvelope(response, symKey))).toEqual({
      jsonrpc: '2.0', id: 11, result: '0x1',
    });
    expect(sdkDecrypt({ symKey, encoded: response })).toBe(JSON.stringify({
      jsonrpc: '2.0', id: 11, result: '0x1',
    }));
  });

  test('bounds oversized WC requests and rejects malformed envelopes', async () => {
    const adapter = new WalletConnect({ request: async () => 'unused' });
    expect(await adapter.forward({
      jsonrpc: '2.0', id: 12, method: 'wc_sessionRequest',
      params: { chainId: 'eip155:1', request: { method: 'personal_sign', params: ['x'.repeat(1_100_000)] } },
    })).toMatchObject({ id: 12, error: { code: -32602, message: 'WalletConnect request is too large' } });
    expect(await adapter.forward(undefined)).toMatchObject({ id: 0, error: { code: -32602 } });
    expect(() => wcRequest(1, 'bad method', {})).toThrow('RPC request is invalid');
  });

  test('preserves application error codes instead of collapsing them', async () => {
    const rejected = new WalletConnect({
      request: async () => {
        throw Object.assign(new Error('User rejected'), { code: 4001 });
      },
    });
    expect(await rejected.forward(wcRequest(9, 'wc_sessionRequest', {
      chainId: 'eip155:1', request: { method: 'personal_sign' },
    }))).toEqual({
      jsonrpc: '2.0', id: 9, error: { code: 4001, message: 'User rejected' },
    });

    const crashed = new WalletConnect({ request: async () => { throw new Error('boom'); } });
    expect(await crashed.forward(wcRequest(10, 'wc_sessionRequest', {
      chainId: 'eip155:1', request: { method: 'eth_chainId' },
    }))).toEqual({
      jsonrpc: '2.0', id: 10, error: { code: -32603, message: 'boom' },
    });
  });
});

test('WalletConnect rejects oversized envelopes before decoding', async () => {
  const { decodeWcEnvelope } = await import('@dapp-connect/sdk/walletconnect');
  expect(() => decodeWcEnvelope('A'.repeat(3_000_000), '11'.repeat(32)))
    .toThrow('too large');
});
