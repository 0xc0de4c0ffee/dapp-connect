import type { Store } from './storage.ts';

export interface PersistedEnvelope<T> {
  version: number;
  value: T;
}

export interface Persisted<T> {
  load(): T | undefined;
  save(value: T): void;
  clear(): void;
}

/**
 * Versioned JSON state over any `Store`. Keep secrets out of production
 * storage unless the host explicitly provides encrypted/durable storage.
 */
export function persist<T>(
  storage: Store,
  key: string,
  version = 1,
): Persisted<T> {
  return {
    load(): T | undefined {
      const value = storage.get<PersistedEnvelope<T> | undefined>(key, undefined);
      return value?.version === version ? value.value : undefined;
    },
    save(value: T): void {
      storage.set(key, { version, value } satisfies PersistedEnvelope<T>);
    },
    clear(): void {
      storage.remove(key);
    },
  };
}
