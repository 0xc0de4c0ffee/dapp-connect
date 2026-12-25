import { expect, test } from 'bun:test';
import { startNostrRelay } from '../../../tests/relay/nostr/relay.ts';
import { ErcXDappConnect, ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';

test('live local relay: handleEvm resolves and enforces the effective chain', async () => {
  const relay = startNostrRelay({ port: 0 });
  const dapp = new ErcXDappConnect({ relays: [relay.url] });
  const wallet = new ErcXDappConnectWallet({ relays: [relay.url], providerChainId: () => 137 });
  try {
    const invite = await dapp.createInvite({ authority: 'app.eth' });
    const accepting = wallet.accept(invite);
    await dapp.waitForSession();
    await accepting;
    const contexts: Array<{ id: string; method: string }> = [];
    wallet.handleEvm('wallet_sendCalls', (params, context) => {
      contexts.push(context);
      return { id: '0x1' };
    });
    wallet.handleEvm('wallet_watchAsset', () => true);
    wallet.handleEvm('wallet_switchEthereumChain', () => null);
    await dapp.select([
      'wallet_sendCalls', 'wallet_watchAsset', 'wallet_switchEthereumChain',
    ]);

    // wallet_sendCalls: the param chain must equal the effective chain. A
    // well-formed conflicting chainId is invalid params (-32602), not 4901.
    await expect(dapp.request({
      method: 'wallet_sendCalls',
      params: [{ chainId: '0x1', from: '0x00', calls: [] }],
    })).rejects.toMatchObject({ code: -32602, message: 'wallet_sendCalls chainId conflicts with effective chain' });
    await expect(dapp.request<{ id: string }>({
      method: 'wallet_sendCalls',
      params: [{ chainId: '0x89', from: '0x00', calls: [] }],
    })).resolves.toEqual({ id: '0x1' });
    // EIP-5792 requires chainId on wallet_sendCalls; missing or malformed
    // values are invalid params, not a chain mismatch.
    await expect(dapp.request<{ id: string }>({
      method: 'wallet_sendCalls',
      params: [{ from: '0x00', calls: [] }],
    })).rejects.toMatchObject({ code: -32602, message: 'wallet_sendCalls chainId is required' });
    await expect(dapp.request<{ id: string }>({
      method: 'wallet_sendCalls',
      params: [{ chainId: '0x01', from: '0x00', calls: [] }],
    })).rejects.toMatchObject({ code: -32602, message: 'wallet_sendCalls chainId is invalid' });
    // The handler context carries the normalized effective chain.
    expect(contexts[0]).toMatchObject({ method: 'wallet_sendCalls', chainId: '0x89' });

    // wallet_watchAsset: an optional asset chain must equal the effective chain.
    // EIP-747 defines `options.chainId` as a decimal EIP-155 number.
    const asset = (chainId?: number) => ({
      type: 'ERC20',
      options: {
        address: '0x1111111111111111111111111111111111111111',
        symbol: 'T', decimals: 18,
        ...(chainId === undefined ? {} : { chainId }),
      },
    });
    await expect(dapp.request({
      method: 'wallet_watchAsset', params: asset(1),
    })).rejects.toMatchObject({ code: -32602, message: 'wallet_watchAsset chainId conflicts with effective chain' });
    await expect(dapp.request({
      method: 'wallet_watchAsset', params: asset(137),
    })).resolves.toBe(true);
    await expect(dapp.request({
      method: 'wallet_watchAsset', params: asset(),
    })).resolves.toBe(true);

    // wallet_switchEthereumChain is exempt from the equality rule.
    await expect(dapp.request({
      method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }],
    })).resolves.toBeNull();
  } finally {
    await dapp.close();
    await wallet.close();
    relay.close();
  }
}, 15_000);
