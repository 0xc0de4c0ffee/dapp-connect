import { expect, test } from 'bun:test';
import { Rpc } from '@dapp-connect/sdk';
import { type EvmCall } from '@dapp-connect/sdk/evm';
import { DebugRecorder } from 'dapp-connect/shared';

const call: EvmCall = {
  contract: '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb',
  function: 'transfer(address,uint256)',
  args: ['0x0000000000000000000000000000000000000001', '1000'],
  chainId: '0x1',
};

test('keeps chain/RPC methods in the opt-in Rpc adapter', async () => {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const contexts: unknown[] = [];
  const rpc = new Rpc({
    request: async (request, context) => {
      calls.push(request as unknown as { method: string; params?: unknown });
      contexts.push(context);
      if (request.method === 'eth_estimateGas') return { gas: '0x5208' };
      if (request.method === 'eth_sendTransaction') return { hash: `0x${'a'.repeat(64)}` };
      return '0x1';
    },
  }, '0x1');
  expect(await rpc.call(call)).toBe('0x1');
  expect(await rpc.estimateGas(call)).toBe('0x5208');
  expect(await rpc.sendTransaction(call)).toHaveLength(66);
  expect(calls.map((request) => request.method)).toEqual([
    'eth_call', 'eth_estimateGas', 'eth_sendTransaction',
  ]);
  const tx = calls[2]!.params as [{ data: string }];
  expect(tx[0].data.startsWith('0xa9059cbb')).toBe(true);
  expect(contexts).toEqual([{ chainId: '0x1' }, { chainId: '0x1' }, { chainId: '0x1' }]);
});

test('supports direct chain/account reads and validates results', async () => {
  const rpc = new Rpc({
    request: async (request) => request.method === 'eth_chainId'
      ? '0x1'
      : ['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb'],
  });
  expect(await rpc.chainIdValue()).toBe('0x1');
  expect(await rpc.accounts()).toHaveLength(1);
  await expect(new Rpc({ request: async () => ({ gas: 'fast' }) }).estimateGas(call))
    .rejects.toThrow('estimate');
  await expect(new Rpc({ request: async () => ({ hash: '0x1' }) }).sendTransaction(call))
    .rejects.toThrow('send result');
});

test('injects a local simulator instead of chain RPC', async () => {
  let requests = 0;
  const rpc = new Rpc({
    request: async () => { requests++; throw new Error('RPC should not be called'); },
  }, '0x1', {
    async simulate(input) {
      if (input.kind === 'call') return { result: '0x1' };
      if (input.kind === 'estimate') return { gas: '0x5208' };
      return { hash: `0x${'b'.repeat(64)}` };
    },
  });
  expect(await rpc.call(call)).toBe('0x1');
  expect(await rpc.estimateGas(call)).toBe('0x5208');
  expect(await rpc.sendTransaction(call)).toHaveLength(66);
  expect(requests).toBe(0);
});

test('emits opt-in EVM diagnostics without request payloads', async () => {
  const recorder = new DebugRecorder();
  const rpc = new Rpc({ request: async () => '0x1' }, '0x1', undefined, recorder.handler);
  expect(await rpc.call(call)).toBe('0x1');
  const events = recorder.snapshot();
  expect(events.map((event) => event.action)).toEqual(['request_started', 'request_succeeded']);
  expect(events.every((event) => event.scope === 'evm.rpc')).toBe(true);
  expect(JSON.stringify(events)).not.toContain(call.contract);
  expect(JSON.stringify(events)).not.toContain(call.args![0]);
});
