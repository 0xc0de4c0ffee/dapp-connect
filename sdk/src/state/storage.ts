export interface Store {
  get<T>(key: string, fallback: T): T;
  set<T>(key: string, value: T): void;
  remove(key: string): void;
  clear(): void;
}

function prefix(namespace: string, key: string): string {
  return `${namespace}:${key}`;
}

/** Browser localStorage adapter for UI preferences and recent wallets. */
export function web(namespace = 'dapp-connect', storage: Storage = globalThis.localStorage): Store {
  return {
    get<T>(key: string, fallback: T): T {
      const raw = storage.getItem(prefix(namespace, key));
      if (raw === null) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    },
    set<T>(key: string, value: T): void {
      storage.setItem(prefix(namespace, key), JSON.stringify(value));
    },
    remove(key: string): void {
      storage.removeItem(prefix(namespace, key));
    },
    clear(): void {
      for (let index = storage.length - 1; index >= 0; index--) {
        const key = storage.key(index);
        if (key?.startsWith(`${namespace}:`)) storage.removeItem(key);
      }
    },
  };
}

/** In-memory storage for tests and non-browser hosts. */
export function memory(): Store & { dump(): Record<string, string> } {
  const values = new Map<string, string>();
  return {
    get<T>(key: string, fallback: T): T {
      const raw = values.get(key);
      if (raw === undefined) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    },
    set<T>(key: string, value: T): void {
      values.set(key, JSON.stringify(value));
    },
    remove(key: string): void {
      values.delete(key);
    },
    clear(): void {
      values.clear();
    },
    dump(): Record<string, string> {
      return Object.fromEntries(values);
    },
  };
}
