import { expect, test } from 'bun:test';
import {
  assertEvmAccounts,
  assertEvmChainId,
  decodeEvmParams,
  decodeEvmResult,
  encodeEvmParams,
  encodeEvmResult,
} from 'dapp-connect/shared';

test('EVM provider codec is plain JSON', () => {
  const params = ['0x' + '60'.repeat(50_000)];
  const encoded = encodeEvmParams(params);
  expect(encoded).toBe(JSON.stringify(params));
  expect(encoded).not.toContain('__dapp-connect__');
  expect(decodeEvmParams(encoded)).toEqual(params);
  expect(decodeEvmResult(encodeEvmResult({ bytecode: '0x60' }))).toEqual({ bytecode: '0x60' });
});

test('validates EVM chain IDs and accounts', () => {
  expect(assertEvmChainId('0x1')).toBe('0x1');
  expect(() => assertEvmChainId('1')).toThrow('chain ID');
  expect(assertEvmAccounts(['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb'])).toHaveLength(1);
  expect(() => assertEvmAccounts(['0x1234'])).toThrow('accounts');
});
