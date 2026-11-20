import type { SimplePool } from 'nostr-tools/pool';

export interface CapturedPool {
  event?: any;
  filter?: any;
  params?: any;
}

/** Capture publishes/subscriptions without opening sockets. */
export function capturePool(
  captured: CapturedPool,
  options: { failFirstWithMultiple?: boolean } = {},
): SimplePool {
  return {
    publish: (relays: string[], event: any) => {
      captured.event = event;
      return relays.map((_relay, index) =>
        options.failFirstWithMultiple && index === 0 && relays.length > 1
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
