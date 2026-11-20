import { expect, test } from 'bun:test';
import { ercXEvmHandler } from '@dapp-connect/sdk/evm';

test('ERC-X EVM wrapper accepts methods without params', async () => {
  const handler = ercXEvmHandler((params, context) => {
    expect(params).toEqual([]);
    expect(context).toEqual({ id: '7', method: 'eth_chainId' });
    return '0x1';
  });
  expect(await handler(undefined, { id: 7, method: 'eth_chainId' })).toBe('0x1');
});

test('ERC-X EVM wrapper rejects non-object params', async () => {
  const handler = ercXEvmHandler(() => 'unused');
  await expect(handler('bad' as never, { id: 1, method: 'eth_call' })).rejects.toThrow('params');
});
