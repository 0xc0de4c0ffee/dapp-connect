import { RelayPolicy, type UnknownRelayPolicy } from '@dapp-connect/sdk';

export interface RelaySettings {
  relays: string[];
  unknown: UnknownRelayPolicy;
  allowLocalhost: boolean;
}

export interface SettingsStore {
  get<T>(key: string, fallback: T): T;
  set<T>(key: string, value: T): void;
}

const STORAGE_KEY = 'relay-settings';
const UNKNOWN_VALUES = new Set<UnknownRelayPolicy>(['allow', 'warn', 'deny']);

function normalizeRelay(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Relay URL is invalid: ${value}`);
  }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash) {
    throw new Error(`Relay URL must be credential-free ws:// or wss://: ${value}`);
  }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (!local && url.protocol !== 'wss:') {
    throw new Error(`Remote relays must use wss://: ${value}`);
  }
  return url.href;
}

export function defaultRelaySettings(defaults: readonly string[]): RelaySettings {
  return {
    relays: defaults.map(normalizeRelay),
    unknown: 'warn',
    allowLocalhost: true,
  };
}

export function parseRelayText(text: string): string[] {
  const parts = text.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 8) throw new Error('Relays must contain 1..8 URLs');
  const relays = parts.map(normalizeRelay);
  if (new Set(relays).size !== relays.length) throw new Error('Relay URLs must be distinct');
  return relays;
}

export function parseRelaySettings(input: {
  text: string;
  unknown: string;
  allowLocalhost: boolean;
}): RelaySettings {
  if (!UNKNOWN_VALUES.has(input.unknown as UnknownRelayPolicy)) {
    throw new Error('Unknown relay policy is invalid');
  }
  if (typeof input.allowLocalhost !== 'boolean') {
    throw new Error('Localhost relay policy is invalid');
  }
  return {
    relays: parseRelayText(input.text),
    unknown: input.unknown as UnknownRelayPolicy,
    allowLocalhost: input.allowLocalhost,
  };
}

export function loadRelaySettings(
  store: SettingsStore,
  defaults: readonly string[],
): RelaySettings {
  const base = defaultRelaySettings(defaults);
  const saved = store.get<RelaySettings | null>(STORAGE_KEY, null);
  if (!saved || typeof saved !== 'object') return base;
  try {
    const settings = parseRelaySettings({
      text: Array.isArray(saved.relays) ? saved.relays.join('\n') : '',
      unknown: saved.unknown,
      allowLocalhost: saved.allowLocalhost,
    });
    return settings;
  } catch {
    return base;
  }
}

export function saveRelaySettings(store: SettingsStore, settings: RelaySettings): void {
  store.set(STORAGE_KEY, settings);
}

export function resetRelaySettings(store: SettingsStore): void {
  store.set(STORAGE_KEY, null);
}

export function relaySettingsText(settings: RelaySettings): string {
  return settings.relays.join('\n');
}

export function createRelayPolicy(settings: RelaySettings): RelayPolicy {
  return new RelayPolicy({
    allowLocalhost: settings.allowLocalhost,
    unknown: settings.unknown,
  });
}
