import { expect, test } from 'bun:test';
import {
  createRelayPolicy,
  defaultRelaySettings,
  loadRelaySettings,
  parseRelaySettings,
  parseRelayText,
  resetRelaySettings,
  saveRelaySettings,
} from '../../../example/shared/relay-settings.ts';

function memoryStore() {
  const values = new Map<string, unknown>();
  return {
    get<T>(key: string, fallback: T): T {
      return values.has(key) ? values.get(key) as T : fallback;
    },
    set<T>(key: string, value: T): void { values.set(key, value); },
  };
}

test('relay settings validate, persist, and reset with defaults', () => {
  const defaults = ['ws://127.0.0.1:4444/relay'];
  const store = memoryStore();
  expect(loadRelaySettings(store, defaults)).toEqual(defaultRelaySettings(defaults));
  const settings = parseRelaySettings({
    text: 'wss://relay.example\nwss://backup.example/',
    unknown: 'deny',
    allowLocalhost: false,
  });
  expect(settings).toEqual({
    relays: ['wss://relay.example/', 'wss://backup.example/'],
    unknown: 'deny',
    allowLocalhost: false,
  });
  saveRelaySettings(store, settings);
  expect(loadRelaySettings(store, defaults)).toEqual(settings);
  resetRelaySettings(store);
  expect(loadRelaySettings(store, defaults)).toEqual(defaultRelaySettings(defaults));
  expect(() => parseRelayText('')).toThrow('1..8');
  expect(() => parseRelayText('ws://remote.example')).toThrow('wss://');
  expect(() => parseRelayText('wss://a.example,wss://a.example/')).toThrow('distinct');
  expect(() => parseRelaySettings({ text: 'wss://a.example', unknown: 'bad', allowLocalhost: true }))
    .toThrow('policy');
  expect(createRelayPolicy(settings).check(['wss://unknown.example']).rejected)
    .toEqual(['wss://unknown.example/']);
  expect(createRelayPolicy(settings).check(['ws://127.0.0.1:4444/relay']).rejected)
    .toEqual(['ws://127.0.0.1:4444/relay']);
});
