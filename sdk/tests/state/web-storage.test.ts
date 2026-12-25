import { expect, test } from 'bun:test';
import { web } from '@dapp-connect/sdk/state';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key(index: number) { return [...data.keys()][index] ?? null; },
    getItem(key: string) { return data.get(key) ?? null; },
    setItem(key: string, value: string) { data.set(key, value); },
    removeItem(key: string) { data.delete(key); },
    clear() { data.clear(); },
    dump: () => Object.fromEntries(data),
  } as Storage & { dump(): Record<string, string> };
}

test('web storage namespaces keys and survives malformed JSON', () => {
  const storage = fakeStorage({ 'other:key': '1', 'app:bad': '{' });
  const store = web('app', storage);
  expect(store.get('missing', 'fallback')).toBe('fallback');
  expect(store.get('bad', 'fallback')).toBe('fallback');
  store.set('theme', 'dark');
  expect(storage.dump()['app:theme']).toBe('"dark"');
  expect(store.get('theme', 'light')).toBe('dark');
  store.remove('theme');
  expect(store.get('theme', 'light')).toBe('light');
  store.clear();
  expect(storage.dump()).toEqual({ 'other:key': '1' });
});
