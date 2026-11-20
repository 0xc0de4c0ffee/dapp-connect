/** Reference-counted relay scope for one auth identity. */

import { SimplePool } from 'nostr-tools/pool';
import { RelayPool, sharedRelayPool } from './pool.ts';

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
