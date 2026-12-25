import { expect, test } from 'bun:test';
import { RelayInfoStore } from '../../src/transport/relay-policy.ts';

test('relay info store fetches, projects policy, NIP-40 evidence, and prunes', async () => {
  const active = [['wss://a.example/']];
  const calls: string[] = [];
  const store = new RelayInfoStore(true, {
    fetch: (async (input: string) => {
      calls.push(String(input));
      const a = String(input).includes('a.example');
      return new Response(JSON.stringify(a
        ? { supported_nips: [1, 40], limitation: { auth_required: true, max_content_length: 12 } }
        : { limitation: { restricted_writes: true, payment_required: true } }), { status: 200 });
    }) as unknown as typeof fetch,
  }, () => active);
  store.queue(['wss://a.example/']);
  await store.ready();
  expect(store.info('wss://a.example/')).toMatchObject({ max_content_length: 12, auth_required: true });
  expect(store.infos(['wss://a.example/', 'wss://missing.example/'])).toHaveLength(1);
  expect(store.policy(['wss://a.example/'])).toEqual({
    authRequired: true, restrictedWrites: false, paymentRequired: false,
  });
  expect(store.supportsStored(['wss://a.example/'])).toBe(true);

  active[0] = ['wss://b.example/'];
  store.relaysChanged();
  expect(store.info('wss://a.example/')).toBeUndefined();
  store.queue(['wss://b.example/']);
  await store.ready();
  expect(store.policy(['wss://b.example/'])).toEqual({
    authRequired: false, restrictedWrites: true, paymentRequired: true,
  });
  expect(store.supportsStored(['wss://b.example/'])).toBe(false);
  expect(calls).toHaveLength(2);
});

test('relay info store ignores stale in-flight fetches and disabled mode', async () => {
  let release!: (value: Response) => void;
  const active = [['wss://old.example/']];
  const store = new RelayInfoStore(true, {
    fetch: (() => new Promise<Response>((resolve) => { release = resolve; })) as unknown as typeof fetch,
  }, () => active);
  store.queue(['wss://old.example/']);
  await Bun.sleep(0);
  active[0] = ['wss://new.example/'];
  store.relaysChanged();
  release(new Response(JSON.stringify({ limitation: { auth_required: true } }), { status: 200 }));
  await store.ready();
  expect(store.info('wss://old.example/')).toBeUndefined();

  const disabled = new RelayInfoStore(false, {}, () => active);
  disabled.queue(['wss://new.example/']);
  await disabled.ready();
  expect(disabled.info('wss://new.example/')).toBeUndefined();
  expect(disabled.enabled).toBe(false);
});
