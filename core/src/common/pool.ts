import { SimplePool } from 'nostr-tools/pool';

export { RelayScope } from './relay-scope.ts';

export interface RelayPoolOptions {
  enableReconnect?: boolean;
  /** Maximum distinct auth-identity/relay pairs retained across all connections. */
  maxRelays?: number;
}

interface Bucket {
  pool: SimplePool;
  counts: Map<string, number>;
}

/**
 * Shared relay pool for Nostr connections.
 *
 * Relays are reference-counted per connection (including `set_relays` handshake
 * updates). Connections with the same auth identity share one `SimplePool`;
 * distinct identities get separate pools because `nostr-tools` caches one
 * NIP-42 AUTH per relay socket. A relay socket is closed only when the last
 * holder of that identity releases it.
 */
export class RelayPool {
  readonly #enableReconnect: boolean;
  readonly #buckets = new Map<string, Bucket>();
  readonly #maxRelays: number;

  constructor(options: RelayPoolOptions = {}) {
    this.#enableReconnect = options.enableReconnect ?? true;
    this.#maxRelays = options.maxRelays ?? 64;
    if (!Number.isSafeInteger(this.#maxRelays) || this.#maxRelays < 1) {
      throw new Error('Relay pool limit is invalid');
    }
  }

  #bucket(authKey: string): Bucket {
    let bucket = this.#buckets.get(authKey);
    if (!bucket) {
      bucket = {
        pool: new SimplePool({ enableReconnect: this.#enableReconnect }),
        counts: new Map(),
      };
      this.#buckets.set(authKey, bucket);
    }
    return bucket;
  }

  /** Pool for the default (unscoped) auth identity. */
  get pool(): SimplePool {
    return this.#bucket('').pool;
  }

  /** Pool owned by one auth identity; never share a socket across identities. */
  poolFor(authKey: string): SimplePool {
    return this.#bucket(authKey).pool;
  }

  retain(relays: string[], authKey = ''): void {
    if (!relays.length) return;
    const existing = this.#buckets.get(authKey);
    const additions = new Set(relays.filter((relay) => !existing?.counts.has(relay)));
    let total = additions.size;
    for (const item of this.#buckets.values()) total += item.counts.size;
    if (total > this.#maxRelays) {
      throw new Error('Relay pool limit reached');
    }
    const bucket = this.#bucket(authKey);
    for (const relay of relays) {
      bucket.counts.set(relay, (bucket.counts.get(relay) ?? 0) + 1);
    }
  }

  release(relays: string[], authKey = ''): void {
    const bucket = this.#buckets.get(authKey);
    if (!bucket) return;
    for (const relay of relays) {
      const count = bucket.counts.get(relay);
      if (!count) continue;
      if (count > 1) {
        bucket.counts.set(relay, count - 1);
        continue;
      }
      bucket.counts.delete(relay);
      bucket.pool.close([relay]);
    }
    if (bucket.counts.size === 0) this.#buckets.delete(authKey);
  }

  /** Distinct relays currently held by at least one connection. */
  relays(): string[] {
    const relays = new Set<string>();
    for (const bucket of this.#buckets.values()) {
      for (const relay of bucket.counts.keys()) relays.add(relay);
    }
    return [...relays].sort();
  }

  close(): void {
    for (const bucket of this.#buckets.values()) {
      bucket.pool.close([...bucket.counts.keys()]);
    }
    this.#buckets.clear();
  }
}

let defaultPool: RelayPool | undefined;

/** Process-wide pool used when a connection does not provide one. */
export function sharedRelayPool(): RelayPool {
  return (defaultPool ??= new RelayPool());
}

/** Close and drop the process-wide pool (tests, shutdown). */
export function closeSharedRelayPool(): void {
  defaultPool?.close();
  defaultPool = undefined;
}
