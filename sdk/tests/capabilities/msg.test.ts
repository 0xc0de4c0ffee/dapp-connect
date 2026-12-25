import { expect, test } from 'bun:test';
import { Msg, MSG_METHODS } from '@dapp-connect/sdk/capabilities';

test('msg helpers validate and send capability requests', async () => {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const msg = new Msg({ request: async (request) => { calls.push(request); return 'ok'; } });

  expect(MSG_METHODS).toEqual(['msg.send', 'msg.inbox']);
  expect(await msg.send('bob', 'hello')).toBe('ok');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ method: 'msg.send', params: [{ to: 'bob', body: 'hello' }] });
  expect(typeof (calls[0]!.params as [{ ts: number }])[0].ts).toBe('number');

  expect(() => msg.send('', 'hello')).toThrow('Message is invalid');
  expect(() => msg.send('bob', '')).toThrow('Message is invalid');
  expect(() => msg.send('bob', 'x'.repeat(9_000))).toThrow('Message is invalid');
  expect(() => msg.send(123 as never, 'hello')).toThrow('Message is invalid');
  expect(() => msg.send('bob', 123 as never)).toThrow('Message is invalid');
});
