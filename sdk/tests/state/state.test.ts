import { describe, expect, test } from 'bun:test';
import { memory, persist } from '@dapp-connect/sdk';

describe('SDK state helpers', () => {
  test('stores preferences without owning keys or sessions', () => {
    const storage = memory();
    storage.set('theme', 'dark');
    expect(storage.get('theme', 'light')).toBe('dark');
    storage.remove('theme');
    expect(storage.get('theme', 'light')).toBe('light');
    storage.set('a', 1);
    storage.clear();
    expect(storage.dump()).toEqual({});
  });

  test('round-trips versioned state and ignores stale versions', () => {
    const storage = memory();
    const state = persist<{ mode: string }>(storage, 'session', 2);
    state.save({ mode: 'nostr' });
    expect(state.load()).toEqual({ mode: 'nostr' });
    expect(persist<{ mode: string }>(storage, 'session', 1).load()).toBeUndefined();
    state.clear();
    expect(state.load()).toBeUndefined();
  });
});
