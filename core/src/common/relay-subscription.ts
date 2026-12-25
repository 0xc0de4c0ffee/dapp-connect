/**
 * Owned relay-subscription seam (contract version 1).
 *
 * `nostr-tools`' SimplePool aggregates EOSE across relays, drops NIP-67 EOSE
 * hints, and reports CLOSED only after every relay closes. Core needs
 * per-relay admission evidence: which relay reached EOSE, which hints it
 * supplied, and the exact CLOSED reason for each read failure.
 *
 * Real pools expose `ensureRelay`; this seam subscribes per relay there. Test
 * doubles that only implement `subscribeMany` keep working through a narrow
 * aggregate adapter, with the same per-relay callback shape.
 */

import type { Event, EventTemplate, VerifiedEvent } from 'nostr-tools';
import type { SimplePool } from 'nostr-tools/pool';

export const RELAY_SUBSCRIPTION_CONTRACT_VERSION = 1 as const;

export interface RelayEoseEvidence {
  readonly url: string;
  readonly hints: readonly string[];
}

export interface RelayCloseEvidence {
  readonly url: string;
  readonly reason: string;
}

export interface RelaySubscriptionHandlers {
  onauth?: (event: EventTemplate) => Promise<VerifiedEvent>;
  onevent: (event: Event, url: string) => void;
  oneose: (evidence: RelayEoseEvidence) => void;
  onclose: (evidence: RelayCloseEvidence) => void;
}

export interface RelaySubscription {
  close(reason?: string): void;
}

interface RawSocket {
  onmessage?: ((event: { data?: unknown }) => void) | null;
}

interface OwnedRelay {
  subscribe(
    filters: unknown[],
    params: {
      id?: string;
      onevent?: (event: Event) => void;
      oneose?: () => void;
      onclose?: (reason: string) => void;
    },
  ): { close(reason?: string): void };
  auth?: (signer: (event: EventTemplate) => Promise<VerifiedEvent>) => Promise<unknown>;
  ws?: RawSocket;
}

interface OwnedPool {
  ensureRelay(url: string): Promise<OwnedRelay>;
  subscribeMany?: SimplePool['subscribeMany'];
}

let nextSubscriptionId = 0;

interface SocketObserver {
  readonly listeners: Map<string, string[]>;
}

/** One raw-frame observer per socket; subscriptions add/remove EOSE hint slots. */
const SOCKET_OBSERVERS = new WeakMap<RawSocket, SocketObserver>();

function forgetEoseHints(relay: OwnedRelay, id: string | undefined): void {
  if (id === undefined) return;
  const socket = relay.ws;
  const observer = socket ? SOCKET_OBSERVERS.get(socket) : undefined;
  observer?.listeners.delete(id);
}

function observeEoseHints(relay: OwnedRelay, id: string, hints: string[]): void {
  const socket = relay.ws;
  if (!socket || typeof socket.onmessage !== 'function') return;
  let observer = SOCKET_OBSERVERS.get(socket);
  if (!observer) {
    const original = socket.onmessage;
    observer = { listeners: new Map() };
    SOCKET_OBSERVERS.set(socket, observer);
    socket.onmessage = (event) => {
      try {
        const raw = typeof event.data === 'string' ? JSON.parse(event.data) : undefined;
        if (Array.isArray(raw) && raw[0] === 'EOSE' && typeof raw[1] === 'string') {
          const hints = observer!.listeners.get(raw[1]);
          if (hints && Array.isArray(raw[2])) {
            hints.length = 0;
            for (const value of raw[2]) {
              if (typeof value === 'string' && !hints.includes(value)) hints.push(value);
            }
          }
        }
      } catch {
        // Malformed relay frames are handled by nostr-tools.
      }
      original(event);
    };
  }
  observer.listeners.set(id, hints);
}


function subscribeOwned(
  pool: OwnedPool,
  relays: readonly string[],
  filter: Record<string, unknown>,
  handlers: RelaySubscriptionHandlers,
): RelaySubscription {
  let closed = false;
  const entries: Array<{
    url: string;
    hintList: string[];
    relay?: OwnedRelay | undefined;
    id?: string | undefined;
    subscription?: { close(reason?: string): void } | undefined;
  }> = relays.map((url) => ({ url, hintList: [] }));

  const closeAll = (reason?: string) => {
    for (const entry of entries) {
      forgetEoseHints(entry.relay!, entry.id);
      entry.id = undefined;
      try { entry.subscription?.close(reason); } catch { /* best-effort */ }
      entry.subscription = undefined;
    }
  };

  const open = async (entry: (typeof entries)[number]) => {
    if (closed) return;
    let relay: OwnedRelay;
    try {
      relay = await pool.ensureRelay(entry.url);
    } catch (error) {
      if (!closed) handlers.onclose({
        url: entry.url,
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (closed) return;
    entry.relay = relay;
    const id = `ercx:${++nextSubscriptionId}`;
    entry.id = id;
    entry.hintList.length = 0;
    observeEoseHints(relay, id, entry.hintList);
    let retried = false;

    const attach = () => {
      if (closed) return;
      entry.subscription = relay.subscribe([filter], {
        id,
        onevent: (event) => {
          if (!closed) handlers.onevent(event, entry.url);
        },
        oneose: () => {
          if (closed) return;
          handlers.oneose({ url: entry.url, hints: [...entry.hintList] });
        },
        onclose: (reason) => {
          if (closed) return;
          if (!retried && handlers.onauth && reason.startsWith('auth-required: ')) {
            retried = true;
            const signer = handlers.onauth;
            if (typeof relay.auth !== 'function') {
              handlers.onclose({ url: entry.url, reason });
              return;
            }
            relay.auth(signer).then(() => {
              if (closed) return;
              forgetEoseHints(relay, entry.id);
              const nextId = `ercx:${++nextSubscriptionId}`;
              entry.id = nextId;
              entry.hintList.length = 0;
              observeEoseHints(relay, nextId, entry.hintList);
              entry.subscription = relay.subscribe([filter], {
                id: nextId,
                onevent: (event) => {
                  if (!closed) handlers.onevent(event, entry.url);
                },
                oneose: () => {
                  if (!closed) handlers.oneose({ url: entry.url, hints: [...entry.hintList] });
                },
                onclose: (nextReason) => {
                  if (!closed) handlers.onclose({ url: entry.url, reason: nextReason });
                },
              });
            }).catch((error: unknown) => {
              if (!closed) handlers.onclose({
                url: entry.url,
                reason: error instanceof Error ? error.message : String(error),
              });
            });
            return;
          }
          handlers.onclose({ url: entry.url, reason });
        },
      });
    };
    attach();
  };

  for (const entry of entries) void open(entry);

  return {
    close(reason = 'closed by caller') {
      if (closed) return;
      closed = true;
      closeAll(reason);
    },
  };
}

function subscribeAggregate(
  pool: SimplePool,
  relays: readonly string[],
  filter: Record<string, unknown>,
  handlers: RelaySubscriptionHandlers,
): RelaySubscription {
  let closed = false;
  const subscription = pool.subscribeMany(relays as string[], filter as any, {
    ...(handlers.onauth === undefined ? {} : { onauth: handlers.onauth }),
    onevent: (event: Event) => {
      if (!closed) handlers.onevent(event, relays[0] ?? '');
    },
    oneose: () => {
      if (closed) return;
      for (const url of relays) handlers.oneose({ url, hints: [] });
    },
    onclose: (closes: Array<{ url: string; reason: string }>) => {
      if (closed) return;
      for (const close of closes) handlers.onclose({ url: close.url, reason: close.reason });
    },
  });
  return {
    close(reason?: string) {
      if (closed) return;
      closed = true;
      try { subscription.close(reason); } catch { /* best-effort */ }
    },
  };
}

/** Subscribe with per-relay EOSE hints and CLOSED reasons. */
export function subscribeRelays(
  pool: SimplePool,
  relays: readonly string[],
  filter: Record<string, unknown>,
  handlers: RelaySubscriptionHandlers,
): RelaySubscription {
  const candidate = pool as unknown as Partial<OwnedPool>;
  if (typeof candidate.ensureRelay === 'function') {
    return subscribeOwned(candidate as OwnedPool, relays, filter, handlers);
  }
  return subscribeAggregate(pool, relays, filter, handlers);
}
