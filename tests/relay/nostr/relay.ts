import { verifyEvent, type Event } from 'nostr-tools';
import { matchFilter, matchFilters, type Filter } from 'nostr-tools/filter';
import { isExpiredEvent } from '@dapp-connect/sdk/nostrconnect';

const MAX_MESSAGE_BYTES = 1_048_576;
const MAX_EVENTS = 10_000;
const MAX_SUBSCRIPTIONS = 128;

interface SocketData {
  subscriptions: Map<string, Filter[]>;
  challenge?: string;
  authed: Set<string>;
}

type Socket = Bun.ServerWebSocket<SocketData>;

export interface NostrRelayOptions {
  port?: number;
  hostname?: string;
  maxEvents?: number;
  /** Send a NIP-42 challenge and require AUTH matching the event author to write. */
  requireAuth?: boolean;
}

export interface NostrRelayStats {
  events: number;
  sockets: number;
  subscriptions: number;
  accepted: number;
  rejected: number;
  purged: number;
  delivered: number;
}

export interface StartedNostrRelay {
  url: string;
  port: number;
  stats(): NostrRelayStats;
  close(): void;
}

function send(socket: Socket, message: unknown[]): void {
  socket.send(JSON.stringify(message));
}

function filters(value: unknown[]): Filter[] {
  if (!value.length || value.length > 16) throw new Error('REQ filters are invalid');
  return value.map((filter) => {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) throw new Error('REQ filter is invalid');
    const parsed = filter as Filter;
    for (const key of ['ids', 'authors', 'kinds'] as const) {
      if (parsed[key] !== undefined && !Array.isArray(parsed[key])) throw new Error('REQ filter is invalid');
    }
    for (const [key, item] of Object.entries(parsed)) {
      if (key.startsWith('#') && !Array.isArray(item)) throw new Error('REQ filter is invalid');
    }
    return parsed;
  });
}

/** In-memory NIP-01 relay for local transport tests; not a production relay. */
export function startNostrRelay(options: NostrRelayOptions = {}): StartedNostrRelay {
  const events: Event[] = [];
  const eventIds = new Set<string>();
  const sockets = new Set<Socket>();
  const maxEvents = options.maxEvents ?? MAX_EVENTS;
  const requireAuth = options.requireAuth === true;
  const counters = { accepted: 0, rejected: 0, purged: 0, delivered: 0 };
  let relayUrl = '';

  function purgeExpired(now = Math.floor(Date.now() / 1_000)): void {
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]!;
      if (!isExpiredEvent(event, now)) continue;
      events.splice(index, 1);
      eventIds.delete(event.id);
      counters.purged++;
    }
  }

  function store(event: Event): void {
    if (isExpiredEvent(event)) return;
    if (eventIds.has(event.id)) return;
    events.push(event);
    eventIds.add(event.id);
    counters.accepted++;
    if (events.length > maxEvents) {
      const removed = events.shift();
      if (removed) eventIds.delete(removed.id);
    }
  }

  function deliver(event: Event): void {
    for (const socket of sockets) {
      for (const [id, subscriptions] of socket.data.subscriptions) {
        if (matchFilters(subscriptions, event)) {
          send(socket, ['EVENT', id, event]);
          counters.delivered++;
        }
      }
    }
  }

  function handle(socket: Socket, raw: string | Uint8Array): void {
    purgeExpired();
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).byteLength > MAX_MESSAGE_BYTES) {
      send(socket, ['NOTICE', 'invalid message']);
      return;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { send(socket, ['NOTICE', 'invalid JSON']); return; }
    if (!Array.isArray(value) || typeof value[0] !== 'string') {
      send(socket, ['NOTICE', 'invalid NIP-01 message']);
      return;
    }
    const [type, ...params] = value;
    if (type === 'EVENT') {
      const event = params[0] as Event | undefined;
      let valid = false;
      try { valid = Boolean(event && typeof event === 'object' && verifyEvent(event)); } catch { /* invalid */ }
      if (!valid) {
        counters.rejected++;
        send(socket, ['OK', event?.id ?? '', false, 'invalid: event verification failed']);
        return;
      }
      if (isExpiredEvent(event!)) {
        counters.rejected++;
        send(socket, ['OK', event!.id, false, 'invalid: event has expired']);
        return;
      }
      if (requireAuth && !socket.data.authed.has(event!.pubkey)) {
        counters.rejected++;
        send(socket, ['OK', event!.id, false, 'auth-required: authenticate the event author']);
        return;
      }
      if (event!.kind >= 20_000 && event!.kind < 30_000) {
        counters.accepted++;
        send(socket, ['OK', event!.id, true, '']);
        deliver(event!);
        return;
      }
      store(event!);
      send(socket, ['OK', event!.id, true, '']);
      deliver(event!);
      return;
    }
    if (type === 'REQ') {
      const id = params[0];
      if (typeof id !== 'string' || !id || id.length > 128) {
        send(socket, ['NOTICE', 'invalid subscription id']);
        return;
      }
      let requested: Filter[];
      try { requested = filters(params.slice(1)); }
      catch (error) {
        send(socket, ['CLOSED', id, error instanceof Error ? error.message : 'invalid filter']);
        return;
      }
      if (socket.data.subscriptions.size >= MAX_SUBSCRIPTIONS) {
        send(socket, ['CLOSED', id, 'too many subscriptions']);
        return;
      }
      socket.data.subscriptions.set(id, requested);
      const selected = new Map<string, Event>();
      for (const filter of requested) {
        const matching = events.filter((event) => matchFilter(filter, event));
        const limit = typeof filter.limit === 'number' ? filter.limit : undefined;
        const page = limit === undefined ? matching : limit === 0 ? [] : matching.slice(-limit);
        for (const event of page) selected.set(event.id, event);
      }
      for (const event of selected.values()) {
        send(socket, ['EVENT', id, event]);
        counters.delivered++;
      }
      send(socket, ['EOSE', id]);
      return;
    }
    if (type === 'CLOSE') {
      if (typeof params[0] === 'string') socket.data.subscriptions.delete(params[0]);
      return;
    }
    if (type === 'AUTH') {
      const event = params[0] as Event | undefined;
      let valid = false;
      try {
        const challenge = socket.data.challenge;
        valid = Boolean(event && typeof event === 'object' && verifyEvent(event) &&
          event.kind === 22_242 && challenge !== undefined &&
          Math.abs(event.created_at - Math.floor(Date.now() / 1_000)) <= 600 &&
          event.tags.some((tag) => tag[0] === 'relay' && tag[1] === relayUrl) &&
          event.tags.some((tag) => tag[0] === 'challenge' && tag[1] === challenge));
      } catch { /* invalid */ }
      if (valid && event) socket.data.authed.add(event.pubkey);
      send(socket, ['OK', event?.id ?? '', valid, valid ? '' : 'invalid: AUTH failed']);
      return;
    }
    if (type === 'COUNT') {
      const id = params[0];
      if (typeof id !== 'string') return;
      let requested: Filter[];
      try { requested = filters(params.slice(1)); }
      catch { send(socket, ['CLOSED', id, 'invalid filter']); return; }
      const count = events.filter((event) => matchFilters(requested, event)).length;
      send(socket, ['COUNT', id, { count }]);
      return;
    }
    send(socket, ['NOTICE', `unsupported message: ${type}`]);
  }

  const hostname = options.hostname ?? '127.0.0.1';
  const configuredPort = options.port ?? 4444;
  const server = Bun.serve<SocketData, never>({
    port: configuredPort,
    hostname,
    fetch(request, server) {
      if (server.upgrade(request, { data: { subscriptions: new Map(), authed: new Set() } })) return;
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'accept, content-type',
      };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if ((request.headers.get('accept') ?? '').includes('application/nostr+json')) {
        return new Response(JSON.stringify({
          name: 'Dapp Connect local relay',
          description: 'In-memory development relay; no persistence or trust claim.',
          supported_nips: [1, 2, 11, 40, 42, 67],
          software: 'dapp-connect-local-relay',
          version: '0.0.0',
          limitation: {
            auth_required: requireAuth,
            payment_required: false,
            restricted_writes: false,
          },
        }), {
          headers: { ...cors, 'content-type': 'application/nostr+json; charset=utf-8' },
        });
      }
      return new Response('DappConnect local Nostr relay\n', {
        headers: { ...cors, 'content-type': 'text/plain; charset=utf-8' },
      });
    },
    websocket: {
      open(socket) {
        sockets.add(socket);
        if (requireAuth) {
          socket.data.challenge = crypto.randomUUID();
          send(socket, ['AUTH', socket.data.challenge]);
        }
      },
      message(socket, message) { handle(socket, message); },
      close(socket) { sockets.delete(socket); },
    },
  });

  const port = server.port ?? configuredPort;
  relayUrl = `ws://${hostname}:${port}/relay`;
  return {
    url: relayUrl,
    port,
    stats: () => ({
      events: events.length,
      sockets: sockets.size,
      subscriptions: [...sockets].reduce((total, socket) => total + socket.data.subscriptions.size, 0),
      ...counters,
    }),
    close: () => server.stop(true),
  };
}
