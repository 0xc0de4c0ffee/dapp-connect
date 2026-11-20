import { expect, test } from 'bun:test';
import {
  assertEvmAccounts, assertEvmChainId, decodeEvmParams, decodeEvmResult,
  encodeEvmParams, encodeEvmResult, parseEvmRequest,
} from '../../src/common/evm.ts';

test('shared EVM codec validates input and preserves request/result shapes', () => {
  expect(() => parseEvmRequest({ method: '', params: [] })).toThrow('method');
  expect(() => parseEvmRequest({ method: 'eth_call', params: 0 })).toThrow('params');
  expect(parseEvmRequest({ method: 'eth_call', params: [] })).toEqual({ method: 'eth_call', params: [] });
  expect(decodeEvmParams(encodeEvmParams({ to: '0x1' }))).toEqual({ to: '0x1' });
  expect(decodeEvmParams(undefined)).toEqual([]);
  expect(decodeEvmResult(encodeEvmResult(null))).toBeNull();
  expect(assertEvmChainId('0x1')).toBe('0x1');
  expect(() => assertEvmChainId('0x01')).toThrow('chain');
  expect(() => assertEvmAccounts(['bad'])).toThrow('accounts');
});
