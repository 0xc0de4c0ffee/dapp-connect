import { SimplePool } from 'nostr-tools/pool';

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

/** Reference-counted relay scope for one auth identity. */
export interface RelayLease {
  readonly pool: SimplePool;
  release(): void;
}

export class RelayScope {
  pool: SimplePool;
  readonly #relayPool: RelayPool | undefined;
  #authKey: string;
  readonly #retained = new Set<string>();
  readonly #leases = new Set<() => void>();

  constructor(authKey: string, pool?: SimplePool | RelayPool) {
    this.#authKey = authKey;
    if (pool instanceof RelayPool) {
      this.#relayPool = pool;
      this.pool = pool.poolFor(authKey);
    } else if (pool) {
      this.#relayPool = undefined;
      this.pool = pool;
    } else {
      this.#relayPool = sharedRelayPool();
      this.pool = this.#relayPool.poolFor(authKey);
    }
  }

  /** Rotate the NIP-42 auth identity used for subsequent retains and publishes. */
  setAuthKey(authKey: string): void {
    if (authKey === this.#authKey) return;
    const previous = this.#authKey;
    const retained = [...this.#retained];
    if (!this.#relayPool) {
      this.#authKey = authKey;
      return;
    }
    // Acquire the new identity's references before committing the switch so a
    // capacity failure leaves ownership consistent under the old identity.
    this.#relayPool.retain(retained, authKey);
    this.#authKey = authKey;
    this.pool = this.#relayPool.poolFor(authKey);
    if (retained.length) this.#relayPool.release(retained, previous);
  }

  /** Acquire an independent reference-counted lease for a subscription. */
  lease(relays: readonly string[]): RelayLease {
    const held = [...new Set(relays)];
    const authKey = this.#authKey;
    const pool = this.pool;
    this.#relayPool?.retain(held, authKey);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.#leases.delete(release);
      this.#relayPool?.release(held, authKey);
    };
    this.#leases.add(release);
    return { pool, release };
  }

  /** Retain relays and return the newly added URLs. */
  retain(relays: string[]): string[] {
    const added = relays.filter((relay) => !this.#retained.has(relay));
    if (!this.#relayPool) {
      for (const relay of added) this.#retained.add(relay);
      return added;
    }
    this.#relayPool.retain(added, this.#authKey);
    for (const relay of added) this.#retained.add(relay);
    return added;
  }

  /** True when this scope owns reference counts in a shared RelayPool. */
  get managed(): boolean {
    return this.#relayPool !== undefined;
  }

  has(relay: string): boolean {
    return this.#retained.has(relay);
  }

  retained(): string[] {
    return [...this.#retained];
  }

  release(relays: string[]): void {
    const released = relays.filter((relay) => this.#retained.delete(relay));
    this.#relayPool?.release(released, this.#authKey);
  }

  close(): void {
    for (const release of [...this.#leases]) release();
    this.release(this.retained());
  }
}
