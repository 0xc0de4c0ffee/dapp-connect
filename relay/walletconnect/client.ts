export interface RelaySubscription {
  id: string;
  data: {
    topic: string;
    message: string;
    attestation: string | null;
    publishedAt: number;
    tag: number;
  };
}

export interface WalletConnectRelayClientOptions {
  url: string;
  timeoutMs?: number;
  onSubscription?: (subscription: RelaySubscription) => void | Promise<void>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Minimal WalletConnect Relay Server RPC client for local tests/apps. */
export class WalletConnectRelayClient {
  readonly #socket: WebSocket;
  readonly #pending = new Map<string, Pending>();
  readonly #timeoutMs: number;
  readonly #onSubscription: WalletConnectRelayClientOptions['onSubscription'];
  #nextId = 0;

  private constructor(options: WalletConnectRelayClientOptions, socket: WebSocket) {
    this.#socket = socket;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#onSubscription = options.onSubscription;
    socket.addEventListener('message', (event) => { this.#receive(String(event.data)); });
    socket.addEventListener('close', () => { this.#rejectPending('WalletConnect relay connection closed'); });
    socket.addEventListener('error', () => { this.#rejectPending('WalletConnect relay connection failed'); });
  }

  #rejectPending(message: string): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.#pending.clear();
  }

  static connect(options: WalletConnectRelayClientOptions): Promise<WalletConnectRelayClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(options.url);
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('WalletConnect relay connection timed out'));
      }, options.timeoutMs ?? 10_000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new WalletConnectRelayClient(options, socket));
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WalletConnect relay connection failed'));
      }, { once: true });
    });
  }

  #receive(raw: string): void {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const message = value as Record<string, unknown>;
    if (message.method === 'irn_subscription') {
      const params = message.params as { data?: RelaySubscription['data']; id?: string } | undefined;
      if (params?.id && params.data) {
        void this.#onSubscription?.({ id: params.id, data: params.data });
      }
      return;
    }
    if (typeof message.id !== 'string') return;
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(message.id);
    if (message.error && typeof message.error === 'object') {
      const error = message.error as { message?: unknown };
      pending.reject(new Error(typeof error.message === 'string' ? error.message : 'Relay request failed'));
    } else {
      pending.resolve(message.result);
    }
  }

  request<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    const id = String(++this.#nextId);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error('WalletConnect relay request timed out'));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.#socket.send(JSON.stringify({ id, jsonrpc: '2.0', method, params }));
    });
  }

  subscribe(topic: string): Promise<string> {
    return this.request<string>('irn_subscribe', { topic });
  }

  publish(topic: string, message: string, tag = 1108): Promise<boolean> {
    return this.request<boolean>('irn_publish', { topic, message, ttl: 300, tag });
  }

  fetchMessages(topic: string): Promise<{ messages: RelaySubscription['data'][]; hasMore: boolean }> {
    return this.request('irn_fetchMessages', { topic });
  }

  close(): void {
    this.#rejectPending('WalletConnect relay client closed');
    this.#socket.close();
  }
}
