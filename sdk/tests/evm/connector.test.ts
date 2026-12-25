import { expect, test } from 'bun:test';
import { EvmConnector, EVM_METHODS } from '@dapp-connect/sdk/evm';
import { manifestCid, type EvmAccessManifest } from '@dapp-connect/sdk/evm';

const manifest: EvmAccessManifest = {
  v: 1,
  chainId: '0x1',
  contracts: [{
    address: '0xab16a96d359ec26a11e2c2b3d8f8b8942d5bfcdb',
    functions: [{ signature: 'transfer(address,uint256)', kind: 'write', selector: '0xa9059cbb' }],
  }],
};
const call = {
  contract: '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb',
  function: 'transfer(address,uint256)',
  args: ['0x0000000000000000000000000000000000000001', '1000'],
  chainId: '0x1',
};

test('announces the dapp-provided manifest and validates the ack', async () => {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const connector = new EvmConnector({
    request: async (request) => {
      calls.push(request);
      return { cid: manifestCid(manifest), accepted: true };
    },
  }, '0x1');
  expect(connector.acknowledged).toBeUndefined();
  expect(await connector.announce(manifest)).toEqual({ cid: manifestCid(manifest), accepted: true });
  expect(connector.acknowledged).toEqual({ cid: manifestCid(manifest), accepted: true });
  expect(calls[0]).toMatchObject({ method: EVM_METHODS.manifest, params: { manifest } });

  const rejected = new EvmConnector({ request: async () => ({ cid: manifestCid(manifest), accepted: false }) });
  await expect(rejected.announce(manifest)).rejects.toThrow('not accepted');
  expect(rejected.acknowledged).toBeUndefined();
});

test('computes calldata and the EIP-712 binding locally', () => {
  const connector = new EvmConnector({ request: async () => undefined }, '0x1');
  const encoded = connector.encode(call);
  expect(encoded.selector).toBe('0xa9059cbb');
  expect(encoded.data.startsWith('0xa9059cbb')).toBe(true);
  expect(encoded.argsHash).toHaveLength(66);
  const binding = connector.binding(call, manifestCid(manifest), 3, 2_000_000_000);
  expect(binding).toMatchObject({
    chainId: '0x1', verifyingContract: call.contract, selector: '0xa9059cbb',
    nonce: 3, deadline: 2_000_000_000, value: '0x0',
  });
  expect(binding.argsHash).toBe(encoded.argsHash);
  expect(() => connector.binding(call, 'bad', 3, 2_000_000_000)).toThrow('manifest CID');
  expect(() => connector.binding(call, manifestCid(manifest), -1, 1)).toThrow('nonce');
});

test('signTypedData keeps the eth_signTypedData_v4 command and validates inputs', async () => {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const connector = new EvmConnector({
    request: async (request) => { calls.push(request); return '0xsig'; },
  });
  expect(await connector.signTypedData(call.contract, { domain: {}, message: {} })).toBe('0xsig');
  expect(calls[0]).toMatchObject({ method: EVM_METHODS.signTypedData });
  expect(() => connector.signTypedData('0x1234', {})).toThrow('address');
  expect(() => connector.signTypedData(call.contract, undefined)).toThrow('Typed data');
  expect(() => new EvmConnector({ request: async () => 'x' }, '1')).toThrow('chain ID');
});

test('accepts bigint ABI arguments and passes chain context on the envelope', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const contexts: unknown[] = [];
  const { Rpc } = await import('@dapp-connect/sdk');
  const rpc = new Rpc({
    request: async (request, context) => {
      requests.push(request as unknown as Record<string, unknown>);
      contexts.push(context);
      return '0x1';
    },
  }, '0x1');
  await rpc.estimateGas({
    contract: call.contract,
    function: 'transfer(address,uint256)',
    args: ['0x0000000000000000000000000000000000000001', 1000n],
    chainId: '0x1',
  });
  expect(contexts[0]).toEqual({ chainId: '0x1' });
  expect(requests[0]!.chainId).toBeUndefined();
  const tx = (requests[0]!.params as Array<Record<string, unknown>>)[0]!;
  expect(tx.chainId).toBeUndefined();
});
