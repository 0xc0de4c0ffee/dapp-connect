import { expect, test } from 'bun:test';
import {
  argsHash,
  decodeArgs,
  decodeFunctionResult,
  encodeArgs,
  encodeFunctionCall,
  parseSignature,
  parseType,
} from '@dapp-connect/sdk/evm';

function word(value: bigint | number): string {
  return BigInt(value).toString(16).padStart(64, '0');
}

test('parses function signatures and rejects malformed ones', () => {
  expect(parseSignature('transfer(address,uint256)')).toEqual({
    name: 'transfer',
    types: ['address', 'uint256'],
  });
  expect(parseSignature('f()')).toEqual({ name: 'f', types: [] });
  expect(() => parseSignature('transfer(address')).toThrow('signature');
  expect(() => parseSignature('f(tuple)')).toThrow('not supported');
});

test('encodes transfer(address,uint256) calldata and args hash', () => {
  const address = '0x0000000000000000000000000000000000000001';
  const calldata = encodeFunctionCall('transfer(address,uint256)', [address, 1000]);
  expect(calldata.startsWith('0xa9059cbb')).toBe(true);
  expect(calldata).toHaveLength(2 + 8 + 64 + 64);
  expect(calldata.slice(10)).toBe(word(1) + word(1000));
  expect(argsHash('transfer(address,uint256)', [address, 1000])).toHaveLength(66);
});

test('computes known selectors', () => {
  expect(encodeFunctionCall('balanceOf(address)', [
    '0x0000000000000000000000000000000000000001',
  ]).slice(0, 10)).toBe('0x70a08231');
  expect(encodeFunctionCall('transfer(address,uint256)', [
    '0x0000000000000000000000000000000000000001',
    1000,
  ]).slice(0, 10)).toBe('0xa9059cbb');
});

test('encodes dynamic strings and dynamic uint arrays with head offsets', () => {
  expect(encodeArgs(['string'], ['hello'])).toBe(
    '0x' + word(32) + word(5) + '68656c6c6f' + '00'.repeat(27),
  );
  expect(encodeArgs(['uint256[]'], [[1, 2, 3]])).toBe(
    '0x' + word(32) + word(3) + word(1) + word(2) + word(3),
  );
});

test('encodes nested dynamic arrays and fixed arrays', () => {
  const encoded = encodeArgs(['string[]'], [['a', 'bb']]);
  expect(encoded).toBe(
    '0x' +
      word(32) +
      word(2) +
      word(64) +
      word(128) +
      word(1) + '61' + '00'.repeat(31) +
      word(2) + '6262' + '00'.repeat(30),
  );
  expect(encodeArgs(['uint8[2]'], [[1, 2]])).toBe('0x' + word(1) + word(2));
  expect(encodeArgs(['bytes3'], ['0xabcdef'])).toBe('0x' + 'abcdef' + '00'.repeat(29));
});

test('decodes transfer, strings, and arrays with strict roundtrips', () => {
  const address = '0x0000000000000000000000000000000000000001';
  expect(decodeArgs(['address', 'uint256'], encodeArgs(['address', 'uint256'], [address, 1000]))).toEqual([
    address,
    1000n,
  ]);
  expect(decodeArgs(['string'], encodeArgs(['string'], ['hello']))).toEqual(['hello']);
});

test('roundtrips dynamic and nested arrays', () => {
  expect(decodeArgs(['uint256[]'], encodeArgs(['uint256[]'], [[1, 2, 3]]))).toEqual([[1n, 2n, 3n]]);
  const values = [['a', 'bb'], [], ['ccc']];
  expect(decodeArgs(['string[][]'], encodeArgs(['string[][]'], [values]))).toEqual([values]);
  expect(decodeArgs(['uint8[2]', 'bytes3', 'bool'], encodeArgs(['uint8[2]', 'bytes3', 'bool'], [
    [1, 2],
    '0xABCDEF',
    true,
  ]))).toEqual([[1n, 2n], '0xabcdef', true]);
});

test('sign-extends negative integers and rejects malformed results', () => {
  expect(encodeArgs(['int8'], [-1])).toBe('0x' + 'ff'.repeat(32));
  expect(decodeArgs(['int8'], '0x' + 'ff'.repeat(32))).toEqual([-1n]);
  expect(() => decodeArgs(['string'], '0x' + word(64) + word(0))).toThrow('offset');
  expect(() => decodeArgs(['bool'], '0x' + word(2))).toThrow('bool');
  expect(() => decodeArgs(['uint256'], '0x' + word(1) + word(2))).toThrow('trailing');
  expect(() => decodeArgs(['bytes1'], '0x' + '01' + '00'.repeat(30) + '01')).toThrow('padding');
});

test('decodes manifest return declarations and bounds fixed arrays', () => {
  const data = encodeArgs(['uint256', 'bool'], [7, true]);
  expect(decodeFunctionResult('(uint256,bool)', data)).toEqual([7n, true]);
  expect(decodeFunctionResult('uint256,bool', data)).toEqual([7n, true]);
  expect(() => decodeFunctionResult('(uint256', data)).toThrow('return types');
  expect(() => encodeArgs(['uint8[0]'], [[]])).toThrow('array type');
  expect(() => encodeArgs(['uint8[65537]'], [[]])).toThrow('array type');
});

test('validates scalar values strictly', () => {
  expect(() => encodeArgs(['uint8'], [256])).toThrow('out of range');
  expect(() => encodeArgs(['uint8'], [-1])).toThrow('out of range');
  expect(() => encodeArgs(['int8'], [-128])).not.toThrow();
  expect(() => encodeArgs(['int8'], [-129])).toThrow('out of range');
  expect(() => encodeArgs(['address'], ['0x1234'])).toThrow('address');
  expect(() => encodeArgs(['bytes'], ['0xzz'])).toThrow('bytes');
  expect(() => encodeArgs(['bytes4'], ['0xaabb'])).toThrow('bytes4');
  expect(() => encodeArgs(['bool'], [1])).toThrow('bool');
  expect(() => encodeArgs(['string'], ['x'.repeat(65_537)])).toThrow('too long');
  expect(() => encodeArgs(['uint257'], [1])).toThrow('integer');
  expect(() => encodeArgs(['function'], ['0x'])).toThrow('not supported');
});

test('rejects non-canonical viem decode results', () => {
  const word = (value: number | bigint) => BigInt(value).toString(16).padStart(64, '0');
  expect(() => decodeArgs(['uint8'], '0x' + word(256))).toThrow('ABI');
  expect(() => decodeArgs(['int8'], '0x' + '00'.repeat(31) + '80')).toThrow('ABI');
  expect(() => decodeArgs(['fixedBytes'] as never, '0x')).toThrow('not supported');
});

test('rejects excessively nested ABI array types', () => {
  expect(() => parseType(`uint256${'[1]'.repeat(65)}`)).toThrow('ABI type is invalid');
});
