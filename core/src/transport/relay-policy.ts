/** Bounded NIP-11 relay-info cache and policy projection. */

import { fetchRelayInfo, type RelayInfo } from '../common/relay-info.ts';

export interface RelayInfoConfig {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface RelayPolicy {
  authRequired: boolean;
  restrictedWrites: boolean;
  paymentRequired: boolean;
}

/**
 * Owns relay-info fetching, cache pruning, and derived policy. `activeRelays`
 * returns the relay sets currently in use (primary relays plus subscription
 * overlap sets), so removed relays can be pruned and stale fetches ignored.
 */
export class RelayInfoStore {
  readonly #enabled: boolean | (() => boolean);
  readonly #config: RelayInfoConfig;
  readonly #activeRelays: () => readonly (readonly string[])[];
  readonly #info = new Map<string, RelayInfo>();
  readonly #pending = new Map<string, number>();
  #epoch = 0;
  #ready: Promise<void> = Promise.resolve();

  constructor(
    enabled: boolean | (() => boolean),
    config: RelayInfoConfig,
    activeRelays: () => readonly (readonly string[])[],
  ) {
    this.#enabled = enabled;
    this.#config = config;
    this.#activeRelays = activeRelays;
  }

  get enabled(): boolean {
    return typeof this.#enabled === 'boolean' ? this.#enabled : this.#enabled();
  }

  #wants(relay: string, epoch?: number): boolean {
    if (this.#activeRelays().some((set) => set.includes(relay))) return true;
    const pendingEpoch = this.#pending.get(relay);
    if (pendingEpoch === undefined || pendingEpoch !== this.#epoch) return false;
    return epoch === undefined || pendingEpoch === epoch;
  }

  #prune(): void {
    for (const relay of [...this.#info.keys()]) {
      if (!this.#wants(relay)) this.#info.delete(relay);
    }
  }

  async #load(relays: readonly string[], epoch: number): Promise<void> {
    const results = await Promise.allSettled(relays.map(async (relay) => ({
      relay,
      info: await fetchRelayInfo(relay, this.#config),
    })));
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      if (!this.#wants(result.value.relay, epoch)) continue;
      this.#info.set(result.value.relay, result.value.info);
    }
  }

  queue(relays: readonly string[]): void {
    if (!this.#enabled) return;
    const pending = relays.filter((relay) =>
      !this.#info.has(relay) && !this.#pending.has(relay));
    if (!pending.length) return;
    const epoch = this.#epoch;
    for (const relay of pending) this.#pending.set(relay, epoch);
    this.#ready = this.#ready
      .then(() => this.#load(pending, epoch))
      .finally(() => pending.forEach((relay) => {
        if (this.#pending.get(relay) === epoch) this.#pending.delete(relay);
      }));
  }

  ready(): Promise<void> {
    return this.#ready;
  }

  /** Notify the cache that the primary relay set changed. */
  relaysChanged(): void {
    this.#epoch++;
    this.#prune();
  }

  info(relay: string): RelayInfo | undefined {
    return this.#info.get(relay);
  }

  infos(relays: readonly string[]): RelayInfo[] {
    return relays.flatMap((relay) => {
      const info = this.#info.get(relay);
      return info ? [info] : [];
    });
  }

  policy(relays: readonly string[]): RelayPolicy {
    const infos = this.infos(relays);
    return {
      authRequired: infos.some((info) => info.auth_required === true),
      restrictedWrites: infos.some((info) => info.restricted_writes === true),
      paymentRequired: infos.some((info) => info.payment_required === true),
    };
  }

  /** Every target relay must advertise NIP-40 before stored mode is usable. */
  supportsStored(relays: readonly string[]): boolean {
    return relays.every((relay) => this.#info.get(relay)?.supported_nips?.includes(40) === true);
  }
}
