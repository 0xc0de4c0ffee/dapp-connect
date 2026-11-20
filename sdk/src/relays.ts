/**
 * Curated open relays. Presence is not a health or trust claim; verify
 * current availability and policy before publishing.
 */
export const PUBLIC_RELAYS = Object.freeze([
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://nostr.mom',
  'wss://relay.nostr.com',
  'wss://relay.mostr.pub',
  'wss://relay.coinos.io',
  'wss://relay.nos.social',
  'wss://nostr.bitcoiner.social',
  'wss://relay.nostrplebs.com',
  'wss://relay.wellorder.net',
  'wss://relay.snort.social',
]);

export type UnknownRelayPolicy = 'allow' | 'warn' | 'deny';

export interface RelayPolicyOptions {
  /** Extra trusted relays beyond the curated public list. */
  allowed?: string[];
  /** Explicitly blocked relay URLs. */
  blacklist?: string[];
  /** Allow ws(s)://localhost and loopback for local demos. */
  allowLocalhost?: boolean;
  unknown?: UnknownRelayPolicy;
}

export interface RelayVerdict {
  relays: string[];
  warnings: string[];
  rejected: string[];
}

/** UI/application relay policy; the core still authenticates event signatures. */
export class RelayPolicy {
  readonly #allowed: Set<string>;
  readonly #blacklist: Set<string>;
  readonly #allowLocalhost: boolean;
  readonly #unknown: UnknownRelayPolicy;

  constructor(options: RelayPolicyOptions = {}) {
    this.#allowed = new Set([...PUBLIC_RELAYS, ...(options.allowed ?? [])].map(normalize));
    this.#blacklist = new Set((options.blacklist ?? []).map(normalize));
    this.#allowLocalhost = options.allowLocalhost ?? false;
    this.#unknown = options.unknown ?? 'warn';
  }

  check(relays: readonly string[]): RelayVerdict {
    const warnings: string[] = [];
    const rejected: string[] = [];
    const accepted: string[] = [];
    for (const raw of relays) {
      let relay: string;
      try {
        relay = normalize(raw);
      } catch {
        rejected.push(raw);
        continue;
      }
      if (this.#blacklist.has(relay)) {
        rejected.push(relay);
        continue;
      }
      if (this.#allowed.has(relay) || (this.#allowLocalhost && isLocal(relay))) {
        accepted.push(relay);
        continue;
      }
      if (this.#unknown === 'deny') {
        rejected.push(relay);
      } else {
        accepted.push(relay);
        if (this.#unknown === 'warn') warnings.push(`Unknown relay: ${relay}`);
      }
    }
    return { relays: accepted, warnings, rejected };
  }

  /** Throw when the policy rejects any relay; warnings are returned otherwise. */
  assert(relays: readonly string[]): RelayVerdict {
    const verdict = this.check(relays);
    if (verdict.rejected.length) throw new Error(`Relay policy rejected: ${verdict.rejected.join(', ')}`);
    return verdict;
  }
}

function normalize(value: string): string {
  const url = new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw new Error('Relay is invalid');
  return url.toString();
}

function isLocal(relay: string): boolean {
  const host = new URL(relay).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}
