import { expect, test } from 'bun:test';
import { accounts, chainId, handle, request } from '@dapp-connect/sdk/evm';

test('EVM peer helpers encode and decode Nostr Connect params/results', async () => {
  const handlers = new Map<string, (params: string[], ctx: { id: string }) => Promise<string>>();
  const endpoint = {
    handle(method: string, handler: (params: string[], ctx: { id: string }) => Promise<string>) {
      handlers.set(method, handler);
    },
  };
  handle(endpoint, 'eth_call', ((params: unknown, context: { id: string }) => {
    expect(params).toEqual([{ to: '0x1' }]);
    expect(context.id).toBe('5');
    return { ok: true };
  }) as never);
  const registered = handlers.get('eth_call')!;
  expect(JSON.parse(await registered([JSON.stringify([{ to: '0x1' }])], { id: '5' })))
    .toEqual({ ok: true });
  await expect(registered([], { id: '5' })).rejects.toThrow('one JSON params');

  const calls: Array<{ method: string; params: string[] }> = [];
  const peer = {
    request: async (method: string, params: string[]) => {
      calls.push({ method, params });
      if (method === 'eth_accounts') return JSON.stringify(['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb']);
      if (method === 'eth_chainId') return JSON.stringify('0x1');
      return JSON.stringify({ echoed: params });
    },
  } as never;
  expect(await request(peer, { method: 'eth_call', params: [{ data: '0x' }] }))
    .toEqual({ echoed: [JSON.stringify([{ data: '0x' }])] });
  expect(await accounts(peer as never)).toEqual(['0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb']);
  expect(await chainId(peer as never)).toBe('0x1');
  expect(calls.map((call) => call.method)).toEqual(['eth_call', 'eth_accounts', 'eth_chainId']);
});
