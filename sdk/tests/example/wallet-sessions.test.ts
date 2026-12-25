import { expect, test } from 'bun:test';
import { WalletSessionRegistry, walletSessionLabel } from '../../../example/shared/wallet-sessions.ts';
import type { ErcXView } from '../../../example/shared/ercx-view.ts';

function endpoint(publicKey: string, remotePubkey: string, status = 'active') {
  return {
    state: { get status() { return status; } },
    session: {
      publicKey,
      state: {
        get status() { return status; },
        remotePubkey,
        relays: ['ws://127.0.0.1:4444/relay'],
      },
    },
  } as never;
}

const view = (direction: ErcXView['direction']): ErcXView => ({
  direction,
  role: direction === 'responder' ? 'dapp' : 'wallet',
  scheme: 'dapp',
  authority: direction === 'responder' ? 'app.wei' : 'wallet.gwei',
  chainId: 1,
  origin: 'http://localhost:5173',
  relays: ['ws://127.0.0.1:4444/relay'],
  methods: ['personal_sign'],
  envelope: 'nip59',
  retention: 0,
});

test('wallet registry keeps multiple sessions and selects a fallback', () => {
  const registry = new WalletSessionRegistry();
  const first = registry.add({
    endpoint: endpoint('11'.repeat(32), '22'.repeat(32)),
    view: view('responder'),
    uri: 'dapp://app.wei/?connect=v1',
    direction: 'responder',
    methods: ['eth_call', 'personal_sign'],
    now: 10,
  });
  const second = registry.add({
    endpoint: endpoint('33'.repeat(32), '44'.repeat(32)),
    view: view('initiator'),
    uri: 'dapp://app.wei/?connect=v1&two=1',
    direction: 'initiator',
    methods: ['personal_sign'],
    now: 20,
  });
  expect(registry.list().map((entry) => entry.id)).toEqual([first.id, second.id]);
  expect(registry.active?.id).toBe(second.id);
  expect(first.methods).toEqual(['eth_call', 'personal_sign']);
  expect(registry.select(first.id)?.id).toBe(first.id);
  expect(registry.active?.id).toBe(first.id);
  expect(registry.remove(first.id)?.id).toBe(first.id);
  expect(registry.active?.id).toBe(second.id);
  expect(registry.remove(second.id)?.id).toBe(second.id);
  expect(registry.active).toBeUndefined();
});

test('wallet registry prunes sessions closed remotely and labels peers', () => {
  const registry = new WalletSessionRegistry();
  const open = registry.add({
    endpoint: endpoint('11'.repeat(32), '22'.repeat(32)),
    direction: 'responder',
    methods: [],
  });
  const closed = registry.add({
    endpoint: endpoint('33'.repeat(32), '44'.repeat(32), 'closed'),
    direction: 'responder',
    methods: [],
  });
  expect(registry.pruneClosed().map((entry) => entry.id)).toEqual([closed.id]);
  expect(registry.list().map((entry) => entry.id)).toEqual([open.id]);
  expect(registry.active?.id).toBe(open.id);
  expect(walletSessionLabel(view('responder'), endpoint('11'.repeat(32), '22'.repeat(32))))
    .toBe('app.wei · localhost:5173');
  expect(walletSessionLabel(view('initiator'), endpoint('11'.repeat(32), '22'.repeat(32))))
    .toBe('dapp localhost:5173 · 22222222…222222');
});
