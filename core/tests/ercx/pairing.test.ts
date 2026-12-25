import { expect, test } from 'bun:test';
import { Pairing } from '../../src/session/pairing.ts';
import type { SessionRequest } from '../../src/wire/types.ts';

const RELAY = 'wss://relay.example/';
const CONNECT: SessionRequest = { id: 1, method: 'session_connect' };

test('finishing an attempt clears it so a delayed connect cannot re-confirm', () => {
  const pairing = new Pairing(1);
  pairing.startInvite('11'.repeat(32), undefined);
  pairing.claim();
  pairing.beginConfirmation('peer', {
    relays: [RELAY], chainId: 1, role: 'wallet', methods: ['personal_sign'],
  }, 1_000, () => {});

  const connect = pairing.afterPublished(
    CONNECT, { id: 1, result: {} }, 'peer',
  );
  expect(connect).toMatchObject({ kind: 'confirm' });

  const confirmed = pairing.afterPublished(
    { id: 2, method: 'session_capabilities' },
    { id: 2, result: {} }, 'peer',
  );
  expect(confirmed).toMatchObject({ kind: 'activate' });

  // A delayed duplicate connect publication from the finished attempt must not
  // mark the confirmation as published again or release its early buffer.
  const stale = pairing.afterPublished(
    CONNECT, { id: 1, result: {} }, 'peer',
  );
  expect(stale).toBeUndefined();
  expect(pairing.replyPublished).toBe(false);
});
