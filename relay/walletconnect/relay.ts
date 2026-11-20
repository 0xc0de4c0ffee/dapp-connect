const TOPIC = /^[0-9a-f]{64}$/;
const MAX_MESSAGE_BYTES = 2_097_152;
const MAX_MESSAGES_PER_TOPIC = 256;
const MAX_BATCH = 500;

interface StoredMessage {
  topic: string;
  message: string;
  attestation: string | null;
  publishedAt: number;
  tag: number;
}

interface SocketData {
  subscriptions: Map<string, string>;
}

type Socket = Bun.ServerWebSocket<SocketData>;

export interface WalletConnectRelayOptions {
  port?: number;
  hostname?: string;
}

export interface WalletConnectRelayStats {
  topics: number;
  messages: number;
  sockets: number;
  subscriptions: number;
  published: number;
}

export interface StartedWalletConnectRelay {
  url: string;
  port: number;
  stats(): WalletConnectRelayStats;
  close(): void;
}

function send(socket: Socket, value: unknown): void {
  socket.send(JSON.stringify(value));
}

function result(socket: Socket, id: unknown, value: unknown): void {
  send(socket, { jsonrpc: '2.0', id, result: value });
}

function error(socket: Socket, id: unknown, code: number, message: string): void {
  send(socket, { jsonrpc: '2.0', id, error: { code, message } });
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error(`${label} is invalid`);
  return value;
}

function topic(value: unknown): string {
  const parsed = text(value, 'topic', 64);
  if (!TOPIC.test(parsed)) throw new Error('topic is invalid');
  return parsed;
}

function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} is invalid`);
  return value as number;
}

function published(value: unknown): StoredMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('message is invalid');
  const message = value as Record<string, unknown>;
  const attestation = message.attestation;
  if (attestation !== undefined && attestation !== null && typeof attestation !== 'string') {
    throw new Error('attestation is invalid');
  }
  return {
    topic: topic(message.topic),
    message: text(message.message, 'message', MAX_MESSAGE_BYTES),
    attestation: typeof attestation === 'string' ? attestation : null,
    publishedAt: Date.now(),
    tag: integer(message.tag ?? 0, 'tag'),
  };
}

/** In-memory WalletConnect Relay Server RPC subset for local tests. */
export function startWalletConnectRelay(options: WalletConnectRelayOptions = {}): StartedWalletConnectRelay {
  const sockets = new Set<Socket>();
  const subscribers = new Map<string, Set<Socket>>();
  const mailbox = new Map<string, StoredMessage[]>();
  let nextSubscription = 0;
  const counters = { published: 0 };

  function publish(message: StoredMessage): void {
    counters.published++;
    const pending = mailbox.get(message.topic) ?? [];
    pending.push(message);
    if (pending.length > MAX_MESSAGES_PER_TOPIC) pending.shift();
    mailbox.set(message.topic, pending);
    for (const socket of subscribers.get(message.topic) ?? []) {
      for (const [id, subscribedTopic] of socket.data.subscriptions) {
        if (subscribedTopic !== message.topic) continue;
        send(socket, {
          jsonrpc: '2.0',
          id,
          method: 'irn_subscription',
          params: {
            id,
            data: {
              topic: message.topic,
              message: message.message,
              attestation: message.attestation,
              publishedAt: message.publishedAt,
              tag: message.tag,
            },
          },
        });
      }
    }
  }

  function subscribe(socket: Socket, requestedTopic: string): string {
    const id = `sub-${++nextSubscription}`;
    socket.data.subscriptions.set(id, requestedTopic);
    const topicSubscribers = subscribers.get(requestedTopic) ?? new Set<Socket>();
    topicSubscribers.add(socket);
    subscribers.set(requestedTopic, topicSubscribers);
    return id;
  }

  function unsubscribe(socket: Socket, id: string, requestedTopic: string): void {
    socket.data.subscriptions.delete(id);
    const topicSubscribers = subscribers.get(requestedTopic);
    topicSubscribers?.delete(socket);
    if (topicSubscribers?.size === 0) subscribers.delete(requestedTopic);
  }

  function handle(socket: Socket, raw: string | Uint8Array): void {
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).byteLength > MAX_MESSAGE_BYTES) {
      return;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const request = value as Record<string, unknown>;
    if (request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
        !('id' in request) || !request.params || typeof request.params !== 'object' ||
        Array.isArray(request.params)) {
      return;
    }
    const id = request.id;
    const params = request.params as Record<string, unknown>;
    try {
      switch (request.method) {
        case 'irn_publish':
          publish(published(params));
          result(socket, id, true);
          return;
        case 'irn_batchPublish': {
          if (!Array.isArray(params.messages) || params.messages.length > MAX_BATCH) {
            throw new Error('messages are invalid');
          }
          const messages = params.messages.map(published);
          messages.forEach(publish);
          result(socket, id, true);
          return;
        }
        case 'irn_subscribe':
          result(socket, id, subscribe(socket, topic(params.topic)));
          return;
        case 'irn_batchSubscribe': {
          if (!Array.isArray(params.topics) || !params.topics.length || params.topics.length > MAX_BATCH) {
            throw new Error('topics are invalid');
          }
          result(socket, id, params.topics.map((item) => subscribe(socket, topic(item))));
          return;
        }
        case 'irn_unsubscribe':
          unsubscribe(socket, text(params.id, 'subscription id', 128), topic(params.topic));
          result(socket, id, true);
          return;
        case 'irn_batchUnsubscribe': {
          if (!Array.isArray(params.subscriptions) || params.subscriptions.length > MAX_BATCH) {
            throw new Error('subscriptions are invalid');
          }
          for (const item of params.subscriptions) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('subscription is invalid');
            const subscription = item as Record<string, unknown>;
            unsubscribe(socket, text(subscription.id, 'subscription id', 128), topic(subscription.topic));
          }
          result(socket, id, true);
          return;
        }
        case 'irn_fetchMessages': {
          const requestedTopic = topic(params.topic);
          const messages = mailbox.get(requestedTopic) ?? [];
          mailbox.delete(requestedTopic);
          result(socket, id, { messages, hasMore: false });
          return;
        }
        case 'irn_batchFetchMessages': {
          if (!Array.isArray(params.topics) || params.topics.length > MAX_BATCH) {
            throw new Error('topics are invalid');
          }
          const messages = params.topics.flatMap((item) => {
            const requestedTopic = topic(item);
            const stored = mailbox.get(requestedTopic) ?? [];
            mailbox.delete(requestedTopic);
            return stored;
          });
          result(socket, id, { messages, hasMore: false });
          return;
        }
        case 'irn_batchReceive':
          result(socket, id, true);
          return;
        default:
          error(socket, id, -32601, 'Method not found');
      }
    } catch (cause) {
      error(socket, id, -32602, cause instanceof Error ? cause.message : 'Invalid params');
    }
  }

  const hostname = options.hostname ?? '127.0.0.1';
  const configuredPort = options.port ?? 4445;
  const server = Bun.serve<SocketData, never>({
    port: configuredPort,
    hostname,
    fetch(request, server) {
      if (server.upgrade(request, { data: { subscriptions: new Map() } })) return;
      return new Response('DappConnect local WalletConnect relay\n', {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    },
    websocket: {
      open(socket) { sockets.add(socket); },
      message(socket, message) { handle(socket, message); },
      close(socket) {
        sockets.delete(socket);
        for (const [id, subscribedTopic] of socket.data.subscriptions) {
          unsubscribe(socket, id, subscribedTopic);
        }
      },
    },
  });

  const port = server.port ?? configuredPort;
  return {
    url: `ws://${hostname}:${port}`,
    port,
    stats: () => {
      const topics = new Set([...mailbox.keys(), ...subscribers.keys()]);
      return {
        topics: topics.size,
        messages: [...mailbox.values()].reduce((total, list) => total + list.length, 0),
        sockets: sockets.size,
        subscriptions: [...sockets].reduce((total, socket) => total + socket.data.subscriptions.size, 0),
        ...counters,
      };
    },
    close: () => server.stop(true),
  };
}
