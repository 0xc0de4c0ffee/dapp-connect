import type { ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';
import type { ErcXView } from './ercx-view.ts';

export interface WalletSessionEntry {
  id: string;
  endpoint: ErcXDappConnectWallet;
  view?: ErcXView;
  uri?: string;
  direction: 'initiator' | 'responder';
  methods: string[];
  label: string;
  createdAt: number;
}

export interface AddWalletSession {
  endpoint: ErcXDappConnectWallet;
  view?: ErcXView | undefined;
  uri?: string | undefined;
  direction: 'initiator' | 'responder';
  methods: readonly string[];
  label?: string | undefined;
  now?: number | undefined;
}

function shortKey(value: string | undefined): string {
  return value ? `${value.slice(0, 8)}…${value.slice(-6)}` : 'unknown peer';
}

export function walletSessionLabel(
  view: ErcXView | undefined,
  endpoint: Pick<ErcXDappConnectWallet, 'session'>,
): string {
  const peer = endpoint.session.state.remotePubkey ?? endpoint.session.publicKey;
  if (view?.direction === 'responder') {
    const host = view.origin ? ` · ${new URL(view.origin).host}` : '';
    return `${view.authority}${host}`;
  }
  if (view?.origin) {
    try {
      return `dapp ${new URL(view.origin).host} · ${shortKey(peer)}`;
    } catch { /* use key fallback */ }
  }
  return `dapp ${shortKey(peer)}`;
}

/** Ordered in-memory wallet sessions; one session is selected for dashboard actions. */
export class WalletSessionRegistry {
  readonly #entries: WalletSessionEntry[] = [];
  readonly #byEndpoint = new WeakMap<ErcXDappConnectWallet, WalletSessionEntry>();
  #activeId: string | undefined;
  #sequence = 0;

  get active(): WalletSessionEntry | undefined {
    return this.#entries.find((entry) => entry.id === this.#activeId);
  }

  get activeId(): string | undefined {
    return this.#activeId;
  }

  list(): readonly WalletSessionEntry[] {
    return [...this.#entries];
  }

  add(input: AddWalletSession): WalletSessionEntry {
    const id = `session-${++this.#sequence}`;
    const entry: WalletSessionEntry = {
      id,
      endpoint: input.endpoint,
      ...(input.view === undefined ? {} : { view: input.view }),
      ...(input.uri === undefined ? {} : { uri: input.uri }),
      direction: input.direction,
      methods: [...new Set(input.methods)].sort(),
      label: input.label ?? walletSessionLabel(input.view, input.endpoint),
      createdAt: input.now ?? Date.now(),
    };
    this.#entries.push(entry);
    this.#byEndpoint.set(input.endpoint, entry);
    this.#activeId = id;
    return entry;
  }

  select(id: string): WalletSessionEntry | undefined {
    const entry = this.#entries.find((item) => item.id === id);
    if (entry) this.#activeId = id;
    return entry;
  }

  get(id: string): WalletSessionEntry | undefined {
    return this.#entries.find((entry) => entry.id === id);
  }

  findByEndpoint(endpoint: ErcXDappConnectWallet): WalletSessionEntry | undefined {
    return this.#byEndpoint.get(endpoint);
  }

  update(id: string, patch: Partial<Pick<WalletSessionEntry, 'view' | 'uri' | 'methods' | 'label'>>): WalletSessionEntry | undefined {
    const entry = this.get(id);
    if (!entry) return undefined;
    if (patch.view !== undefined) entry.view = patch.view;
    if (patch.uri !== undefined) entry.uri = patch.uri;
    if (patch.methods !== undefined) entry.methods = [...new Set(patch.methods)].sort();
    if (patch.label !== undefined) entry.label = patch.label;
    return entry;
  }

  remove(id: string): WalletSessionEntry | undefined {
    const index = this.#entries.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const [entry] = this.#entries.splice(index, 1);
    if (this.#activeId === id) {
      this.#activeId = this.#entries[Math.max(0, index - 1)]?.id ?? this.#entries[0]?.id;
    }
    return entry;
  }

  pruneClosed(now = Date.now()): WalletSessionEntry[] {
    const removed: WalletSessionEntry[] = [];
    for (const entry of [...this.#entries]) {
      if (entry.endpoint.state.status === 'closed' ||
          entry.endpoint.state.status === 'idle' && entry.endpoint.session.state.status === 'closed') {
        const removedEntry = this.remove(entry.id);
        if (removedEntry) removed.push(removedEntry);
      } else if (entry.createdAt > now) {
        entry.createdAt = now;
      }
    }
    return removed;
  }

  clear(): WalletSessionEntry[] {
    const entries = [...this.#entries];
    this.#entries.length = 0;
    this.#activeId = undefined;
    return entries;
  }
}
