import { expect, test } from 'bun:test';
import {
  formatBytes, formatLocalTime, localStorageStats, localTimeZone,
} from '../../../example/shared/local-state.ts';

test('local state reports key counts, bytes, and readable time', () => {
  const values = new Map([['a', '1234'], ['bb', 'x']]);
  const storage = {
    get length() { return values.size; },
    key(index: number) { return [...values.keys()][index] ?? null; },
    getItem(key: string) { return values.get(key) ?? null; },
  };
  expect(localStorageStats(storage)).toEqual({ keys: 2, bytes: 8 });
  expect(formatBytes(9)).toBe('9 B');
  expect(formatBytes(2048)).toBe('2.0 KB');
  expect(formatLocalTime(Date.UTC(2026, 11, 25, 12, 0, 0))).toContain('2026');
  expect(localTimeZone().length).toBeGreaterThan(0);
});
