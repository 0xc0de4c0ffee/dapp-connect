import type { ConnectionChannel } from 'dapp-connect';

/** Two-endpoint in-memory transport used by optional SDK pairing tests. */
export class TestBus {
  readonly handlers = new Map<string, Set<(sender: string, payload: string) => void>>();

  endpoint(publicKey: string): ConnectionChannel {
    return {
      send: async (recipient, payload) => {
        for (const handler of this.handlers.get(recipient) ?? []) handler(publicKey, payload);
      },
      subscribe: (handler) => {
        const handlers = this.handlers.get(publicKey) ?? new Set();
        handlers.add(handler);
        this.handlers.set(publicKey, handlers);
        return () => handlers.delete(handler);
      },
    };
  }
}
