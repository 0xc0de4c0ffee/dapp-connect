import type { SimplePool } from 'nostr-tools/pool';

export interface CapturedPool {
  event?: any;
  filter?: any;
  params?: any;
}

/** Capture publishes/subscriptions without opening sockets. */
export function capturePool(
  captured: CapturedPool,
  options: { failRelay?: string } = {},
): SimplePool {
  return {
    publish: (relays: string[], event: any) => {
      captured.event = event;
      return relays.map((_relay, index) =>
        options.failRelay !== undefined && relays.length === 1 && relays[0] === options.failRelay
          ? Promise.reject(new Error('one relay unavailable'))
          : Promise.resolve('accepted'));
    },
    subscribeMany: (_relays: string[], filter: any, params: any) => {
      captured.filter = filter;
      captured.params = params;
      return { close: () => {} };
    },
  } as unknown as SimplePool;
}
