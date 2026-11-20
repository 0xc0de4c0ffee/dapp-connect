import type { PublicClient } from 'viem';
import { getEnsAddress, getEnsName, getEnsText, normalize, toCoinType } from 'viem/ens';

/**
 * ENSv2 application reads through viem. The SDK does not implement namehash,
 * DNS encoding, Universal Resolver ABI calls, or CCIP-Read. Supply an L1 viem
 * client (mainnet or Sepolia): ENS resolution starts on Ethereum even for L2
 * applications.
 */

export type EnsAddress = `0x${string}`;

export interface EnsResolverOptions {
  /** viem client configured with an ENSv2-ready chain. */
  client: PublicClient;
  /** Optional ENSIP-21 gateway templates; viem's local batch gateway is default. */
  gatewayUrls?: readonly string[];
  /** Optional shared in-memory cache. Use one instance across resolvers. */
  cache?: EnsResolverCache;
}

export interface EnsCacheOptions {
  /** Cache entry lifetime; defaults to five minutes. */
  ttlMs?: number;
  /** Maximum retained entries per client/gateway scope; defaults to 256. */
  maxEntries?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

/**
 * Shared TTL/LRU cache for ENS reads. It coalesces concurrent loads and stores
 * `null` results so repeated misses do not hammer the resolver. Internally it
 * buckets by client/gateway scope so a shared cache cannot mix resolver configs.
 */
export class EnsResolverCache {
  readonly ttlMs: number;
  readonly maxEntries: number;
  readonly #now: () => number;
  readonly #defaultScope = {};
  #scopes = new WeakMap<object, Map<string, {
    value: string | null;
    expiresAt: number;
    generation: number;
  }>>();
  #pendingScopes = new WeakMap<object, Map<string, {
    generation: number;
    promise: Promise<string | null>;
  }>>();
  #generation = 0;

  constructor(options: EnsCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 300_000;
    this.maxEntries = options.maxEntries ?? 256;
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1) {
      throw new Error('ENS cache TTL is invalid');
    }
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new Error('ENS cache size is invalid');
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new Error('ENS cache clock is invalid');
    }
    this.#now = options.now ?? Date.now;
  }

  /** Stable scope reused by resolvers sharing a client and gateway configuration. */
  scope(client: object, discriminator = ''): object {
    if (!client || typeof client !== 'object') throw new Error('ENS cache client is invalid');
    if (typeof discriminator !== 'string') throw new Error('ENS cache scope is invalid');
    const key = `${discriminator}`;
    let scopes = this.#scopesClients.get(client);
    if (!scopes) {
      scopes = new Map();
      this.#scopesClients.set(client, scopes);
    }
    let scope = scopes.get(key);
    if (!scope) {
      scope = {};
      scopes.set(key, scope);
    }
    return scope;
  }

  readonly #scopesClients = new WeakMap<object, Map<string, object>>();

  get(key: string, scope: object = this.#defaultScope): string | null | undefined {
    const entries = this.#entriesFor(scope);
    const entry = entries.get(key);
    if (!entry || entry.generation !== this.#generation) return undefined;
    if (entry.expiresAt <= this.#now()) {
      entries.delete(key);
      return undefined;
    }
    entries.delete(key);
    entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: string | null, scope: object = this.#defaultScope): void {
    const entries = this.#entriesFor(scope);
    entries.delete(key);
    entries.set(key, {
      value,
      expiresAt: this.#now() + this.ttlMs,
      generation: this.#generation,
    });
    while (entries.size > this.maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  async getOrLoad<T extends string | null>(
    key: string,
    load: () => Promise<T>,
    scope: object = this.#defaultScope,
  ): Promise<T> {
    const cached = this.get(key, scope);
    if (cached !== undefined) return cached as T;
    const pending = this.#pendingFor(scope);
    const generation = this.#generation;
    const pendingKey = `${generation}:${key}`;
    const active = pending.get(pendingKey);
    if (active) return await active.promise as T;
    const promise = load()
      .then((value) => {
        if (generation === this.#generation) this.set(key, value, scope);
        return value;
      })
      .finally(() => { pending.delete(pendingKey); });
    pending.set(pendingKey, { generation, promise });
    return await promise;
  }

  clear(): void {
    this.#generation++;
    this.#scopes = new WeakMap();
    this.#pendingScopes = new WeakMap();
  }

  #entriesFor(scope: object): Map<string, {
    value: string | null;
    expiresAt: number;
    generation: number;
  }> {
    let entries = this.#scopes.get(scope);
    if (!entries) {
      entries = new Map();
      this.#scopes.set(scope, entries);
    }
    return entries;
  }

  #pendingFor(scope: object): Map<string, {
    generation: number;
    promise: Promise<string | null>;
  }> {
    let pending = this.#pendingScopes.get(scope);
    if (!pending) {
      pending = new Map();
      this.#pendingScopes.set(scope, pending);
    }
    return pending;
  }
}

/** ENSIP-15 normalization with the SDK's boundary checks. */
export function normalizeEnsName(value: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) {
    throw new Error('ENS name is invalid');
  }
  const name = value.endsWith('.') ? value.slice(0, -1) : value;
  try {
    return normalize(name);
  } catch (error) {
    throw new Error('ENS name is invalid', { cause: error });
  }
}

/** ENSIP-11 coin type for an EVM chain. Chain 1 maps to `60`. */
export function ensCoinType(chainId: number): bigint {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('ENS chain ID is invalid');
  return toCoinType(chainId);
}

/**
 * ENSv2 record reader. Results are identity hints for application policy, never
 * authorization. Reverse results include viem's forward-address verification.
 */
export class EnsResolver {
  readonly #client: PublicClient;
  readonly #gatewayUrls: readonly string[] | undefined;
  readonly #cache: EnsResolverCache | undefined;
  readonly #cacheScope: object | undefined;

  constructor(options: EnsResolverOptions) {
    if (!options?.client || typeof options.client.readContract !== 'function') {
      throw new Error('ENS viem client is required');
    }
    if (options.gatewayUrls !== undefined &&
        (!Array.isArray(options.gatewayUrls) || options.gatewayUrls.length === 0 ||
         options.gatewayUrls.some((url) => typeof url !== 'string' || url.length === 0))) {
      throw new Error('ENS gateway URLs are invalid');
    }
    if (options.cache !== undefined && !(options.cache instanceof EnsResolverCache)) {
      throw new Error('ENS cache is invalid');
    }
    this.#client = options.client;
    this.#gatewayUrls = options.gatewayUrls === undefined ? undefined : [...options.gatewayUrls];
    this.#cache = options.cache;
    this.#cacheScope = this.#cache?.scope(
      this.#client,
      JSON.stringify(this.#gatewayUrls ?? []),
    );
  }

  /** Resolve an EVM address for `chainId`; null means no address record. */
  async address(name: string, chainId = 1): Promise<EnsAddress | null> {
    const normalized = normalizeEnsName(name);
    const coinType = ensCoinType(chainId);
    const load = () => getEnsAddress(this.#client, {
      name: normalized,
      coinType,
      ...(this.#gatewayUrls === undefined ? {} : { gatewayUrls: [...this.#gatewayUrls] }),
    });
    return this.#cache === undefined
      ? await load()
      : await this.#cache.getOrLoad(
          JSON.stringify(['address', coinType.toString(), normalized]),
          load,
          this.#cacheScope!,
        );
  }

  /** Resolve a text record; null means no usable record. */
  async text(name: string, key: string): Promise<string | null> {
    if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
      throw new Error('ENS text record key is invalid');
    }
    const normalized = normalizeEnsName(name);
    const load = () => getEnsText(this.#client, {
      name: normalized,
      key,
      ...(this.#gatewayUrls === undefined ? {} : { gatewayUrls: [...this.#gatewayUrls] }),
    });
    return this.#cache === undefined
      ? await load()
      : await this.#cache.getOrLoad(
          JSON.stringify(['text', normalized, key]),
          load,
          this.#cacheScope!,
        );
  }

  /** ENSIP-19 primary name lookup; null means no verified primary name. */
  async reverse(lookupAddress: string, chainId = 1): Promise<string | null> {
    const address = lookupAddress.toLowerCase();
    const coinType = ensCoinType(chainId);
    const load = () => getEnsName(this.#client, {
      address: lookupAddress as EnsAddress,
      coinType,
      ...(this.#gatewayUrls === undefined ? {} : { gatewayUrls: [...this.#gatewayUrls] }),
    });
    return this.#cache === undefined
      ? await load()
      : await this.#cache.getOrLoad(
          JSON.stringify(['reverse', coinType.toString(), address]),
          load,
          this.#cacheScope!,
        );
  }
}
