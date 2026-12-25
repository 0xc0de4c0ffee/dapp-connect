import { expect, test } from 'bun:test';
import { PAY_METHODS, Sats } from '@dapp-connect/sdk/capabilities';

test('sats helpers validate and send payment requests', async () => {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const sats = new Sats({ request: async (request) => { calls.push(request); return { id: 'p1' }; } });

  expect(PAY_METHODS).toEqual(['pay.request', 'pay.status']);
  expect(await sats.requestPayment({ amountSats: 21_000, memo: 'coffee' }))
    .toEqual({ id: 'p1' });
  expect(calls[0]).toMatchObject({ method: 'pay.request', params: [{ amountSats: 21_000, memo: 'coffee' }] });
  expect(await sats.status('p1')).toEqual({ id: 'p1' });
  expect(calls[1]).toEqual({ method: 'pay.status', params: ['p1'] });

  for (const amountSats of [0, -1, 1.5, 21_000_000 * 100_000_000 + 1, Number.NaN]) {
    expect(() => sats.requestPayment({ amountSats })).toThrow('Payment amount is invalid');
  }
  expect(() => sats.requestPayment({ amountSats: 1, memo: 'x'.repeat(281) })).toThrow('Payment memo is invalid');
  expect(() => sats.requestPayment({ amountSats: 1, expiry: -1 })).toThrow('Payment expiry is invalid');
  expect(() => sats.status('')).toThrow('Payment id is invalid');
  expect(() => sats.status(123 as never)).toThrow('Payment id is invalid');
});
