import { expect, test } from 'bun:test';
import { finalizeEvent, generateSecretKey, type EventTemplate } from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import {
  RELAY_SUBSCRIPTION_CONTRACT_VERSION,
  subscribeRelays,
} from '../../src/common/relay-subscription.ts';

interface ServeOptions {
  onReq: (
    socket: { send(value: string): void },
    subId: string,
    count: number,
    authed: boolean,
  ) => void;
  challenge?: string;
}

function serve(options: ServeOptions) {
  let reqs = 0;
  let authed = false;
  return Bun.serve({
    port: 0,
    fetch(request, server) {
      return server.upgrade(request) ? undefined : new Response('upgrade required', { status: 426 });
    },
    websocket: {
      message(socket, payload) {
        const wire = JSON.parse(String(payload)) as unknown[];
        if (wire[0] === 'AUTH') {
          const event = wire[1] as { id?: string; kind?: number; tags?: string[][] };
          if (event.kind === 22_242 && event.tags?.some(([key]) => key === 'challenge')) {
            authed = true;
            socket.send(JSON.stringify(['OK', event.id, true, '']));
          }
          return;
        }
        if (wire[0] === 'REQ') {
          reqs++;
          options.onReq(socket, String(wire[1]), reqs, authed);
        }
      },
    },
  });
}

test('relay subscription seam exposes per-relay NIP-67 auth hints', async () => {
  const relay = serve({
    onReq(socket, subId) {
      socket.send(JSON.stringify(['EOSE', subId, ['auth']]));
    },
  });
  const pool = new SimplePool();
  const url = `ws://127.0.0.1:${relay.port}/`;
  const eoses: Array<{ url: string; hints: readonly string[] }> = [];
  try {
    expect(RELAY_SUBSCRIPTION_CONTRACT_VERSION).toBe(1);
    const subscription = subscribeRelays(
      pool,
      [url],
      { kinds: [21_059], '#p': ['0'.repeat(64)], limit: 0 },
      {
        onevent: () => {},
        oneose: (evidence) => eoses.push(evidence),
        onclose: () => {},
      },
    );
    for (let i = 0; i < 50 && eoses.length === 0; i++) await Bun.sleep(10);
    expect(eoses).toEqual([{ url, hints: ['auth'] }]);
    subscription.close();
  } finally {
    pool.destroy();
    relay.stop(true);
  }
});

test('relay subscription seam retries NIP-42 auth-required reads after auth', async () => {
  const challenge = 'challenge-1';
  const relay = serve({
    challenge,
    onReq(socket, subId, count, authed) {
      if (count === 1) {
        socket.send(JSON.stringify(['AUTH', challenge]));
        socket.send(JSON.stringify(['CLOSED', subId, 'auth-required: read']));
      } else if (authed) {
        socket.send(JSON.stringify(['EOSE', subId, ['finish']]));
      } else {
        socket.send(JSON.stringify(['CLOSED', subId, 'restricted: read']));
      }
    },
  });
  const pool = new SimplePool();
  const url = `ws://127.0.0.1:${relay.port}/`;
  const eoses: string[][] = [];
  const closes: string[] = [];
  const signer = async (template: EventTemplate) =>
    finalizeEvent(template, generateSecretKey());
  try {
    const subscription = subscribeRelays(
      pool,
      [url],
      { kinds: [21_059], '#p': ['0'.repeat(64)], limit: 0 },
      {
        onauth: signer,
        onevent: () => {},
        oneose: ({ hints }) => eoses.push([...hints]),
        onclose: ({ reason }) => closes.push(reason),
      },
    );
    for (let i = 0; i < 100 && eoses.length === 0 && closes.length === 0; i++) await Bun.sleep(10);
    expect(closes).toEqual([]);
    expect(eoses).toEqual([['finish']]);
    subscription.close();
  } finally {
    pool.destroy();
    relay.stop(true);
  }
});

test('relay subscription seam reports restricted CLOSED per relay', async () => {
  const relay = serve({
    onReq(socket, subId) {
      socket.send(JSON.stringify(['CLOSED', subId, 'restricted: read']));
    },
  });
  const pool = new SimplePool();
  const url = `ws://127.0.0.1:${relay.port}/`;
  const closes: string[] = [];
  try {
    const subscription = subscribeRelays(
      pool,
      [url],
      { kinds: [21_059], '#p': ['0'.repeat(64)], limit: 0 },
      {
        onevent: () => {},
        oneose: () => {},
        onclose: ({ reason }) => closes.push(reason),
      },
    );
    for (let i = 0; i < 50 && closes.length === 0; i++) await Bun.sleep(10);
    expect(closes).toEqual(['restricted: read']);
    subscription.close();
  } finally {
    pool.destroy();
    relay.stop(true);
  }
});
