import { expect, test } from 'bun:test';
import { Sign, SIGN_METHODS } from '@dapp-connect/sdk/capabilities';

test('sign helpers validate and send capability requests', async () => {
  const calls: unknown[] = [];
  const sign = new Sign({ request: async (request) => { calls.push(request); return 'signed'; } });

  expect(SIGN_METHODS).toEqual(['sign.event', 'sign.evm_tx', 'sign.typed_data']);
  expect(await sign.signEvent({ kind: 1, content: 'hi', tags: [], created_at: 1 })).toBe('signed');
  expect(await sign.signTransaction({ to: '0xabc' })).toBe('signed');
  expect(await sign.signTypedData({ domain: {}, message: {} })).toBe('signed');
  expect(calls).toEqual([
    { method: 'sign.event', params: [{ kind: 1, content: 'hi', tags: [], created_at: 1 }] },
    { method: 'sign.evm_tx', params: [{ to: '0xabc' }] },
    { method: 'sign.typed_data', params: [{ domain: {}, message: {} }] },
  ]);

  expect(() => sign.signEvent(undefined)).toThrow('Event template is invalid');
  expect(() => sign.signEvent('event')).toThrow('Event template is invalid');
  expect(() => sign.signTypedData([1, 2])).toThrow('Typed data is invalid');
  expect(() => sign.signTransaction({ data: 'x'.repeat(70_000) })).toThrow('Transaction is invalid');
});
