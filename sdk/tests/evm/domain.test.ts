import { expect, test } from 'bun:test';
import { encodeArgs } from '@dapp-connect/sdk/evm';
import { readEip712Domain, type Eip712DomainReader } from '@dapp-connect/sdk/evm';

const target = '0x1111111111111111111111111111111111111111';
const verifyingContract = '0x2222222222222222222222222222222222222222';
const salt = `0x${'ab'.repeat(32)}`;
const zeroAddress = `0x${'00'.repeat(20)}`;
const zeroBytes32 = `0x${'00'.repeat(32)}`;
const types = ['bytes1', 'string', 'string', 'uint256', 'address', 'bytes32', 'uint256[]'];

function reader(result: string): Eip712DomainReader & { calls: Array<[string, string]> } {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    async call(to, data) {
      calls.push([to, data]);
      return result;
    },
  };
}

test('reads all ERC-5267 EIP-712 domain fields', async () => {
  const source = reader(encodeArgs(types, [
    '0x1f', 'Example', '1', 1n, verifyingContract, salt, [7n, 9n],
  ]));
  await expect(readEip712Domain(target, source)).resolves.toEqual({
    fields: 31,
    name: 'Example',
    version: '1',
    chainId: 1n,
    verifyingContract,
    salt,
    extensions: [7n, 9n],
  });
  expect(source.calls).toEqual([[target, '0x84b0196e']]);
});

test('omits optional fields whose bitmap bits are clear', async () => {
  const source = reader(encodeArgs(types, [
    '0x05', 'Example', '', 10n, zeroAddress, zeroBytes32, [],
  ]));
  await expect(readEip712Domain(target, source)).resolves.toEqual({
    fields: 5,
    name: 'Example',
    chainId: 10n,
    extensions: [],
  });
});

test('rejects invalid targets, unknown bitmap bits, and noncanonical absent fields', async () => {
  await expect(readEip712Domain('0x1234', reader('0x'))).rejects.toThrow('target');
  await expect(readEip712Domain(target, reader(encodeArgs(types, [
    '0x20', '', '', 0n, zeroAddress, zeroBytes32, [],
  ])))).rejects.toThrow('unknown bits');
  await expect(readEip712Domain(target, reader(encodeArgs(types, [
    '0x00', 'unexpected', '', 0n, zeroAddress, zeroBytes32, [],
  ])))).rejects.toThrow('absent name');
});

test('rejects malformed call results', async () => {
  await expect(readEip712Domain(target, reader('0xzz'))).rejects.toThrow('result is invalid');
  const valid = encodeArgs(types, ['0x00', '', '', 0n, zeroAddress, zeroBytes32, []]);
  await expect(readEip712Domain(target, reader(`${valid}00`))).rejects.toThrow('trailing');
});
