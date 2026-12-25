import { emitDebug, type DebugHandler } from 'dapp-connect/shared';
import {
  MAX_JSON_BYTES,
  MAX_PARAM_BYTES,
  type ConnectionChannel,
} from 'dapp-connect/shared';
import { ReceivedDedupe } from 'dapp-connect/shared';
import { randomId, utf8Size } from 'dapp-connect/shared';
import {
  parseRequest,
  parseResponse,
  relayList,
  type Nip46Request,
  type Nip46Response,
} from './protocol.ts';
import { Nip46Error } from './errors.ts';

interface Pending {
  resolve: (result: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type Nip46Handler = (
  params: string[],
  context: { id: string },
) => string | Promise<string>;

export interface ConnectionRpcOptions {
  maxJsonBytes?: number;
  maxParamBytes?: number;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  debug?: DebugHandler;
}

/** Throw from a signer handler to start the NIP-46 auth_url challenge flow. */
export class Nip46AuthError extends Error {}

function limit(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new Nip46Error(`${label} is invalid`, 'invalid_input');
  return value;
}

/** NIP-46 JSON-RPC-like session over an already selected peer. */
export class ConnectionRpc {
  readonly #handlers = new Map<string, Nip46Handler>();
  readonly #afterResponse = new Map<string, () => void>();
  readonly #pending = new Map<string, Pending>();
  readonly #receivedRequests = new ReceivedDedupe();
  readonly #overlap = new Map<() => void, ReturnType<typeof setTimeout>>();
  #remoteCapabilities: Set<string> | undefined;
  readonly #maxJsonBytes: number;
  readonly #maxParamBytes: number;
  readonly #requestTimeoutMs: number;
  readonly #authTimeoutMs: number;
  readonly #debug: DebugHandler | undefined;
  #unsubscribe: (() => void) | undefined;
  relays: string[];

  constructor(
    readonly channel: ConnectionChannel,
    readonly peerPubkey: string,
    relays: string[],
    readonly onAuthUrl: (url: string) => void = () => {},
    options: ConnectionRpcOptions = {},
  ) {
    this.relays = relayList(relays);
    this.#maxJsonBytes = limit(options.maxJsonBytes, MAX_JSON_BYTES, 'NIP-46 JSON limit');
    this.#maxParamBytes = limit(options.maxParamBytes, MAX_PARAM_BYTES, 'NIP-46 param limit');
    this.#requestTimeoutMs = limit(options.requestTimeoutMs, 30_000, 'NIP-46 request timeout');
    this.#authTimeoutMs = limit(options.authTimeoutMs, 30_000, 'NIP-46 auth timeout');
    this.#debug = options.debug;
  }

  start(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.channel.subscribe((sender, payload) => {
      if (sender === this.peerPubkey) void this.#receive(payload).catch(() => undefined);
    });
    emitDebug(this.#debug, 'nostr.rpc', 'started', { relays: this.relays.length }, 'info');
  }

  handle(method: string, handler: Nip46Handler): void {
    this.#handlers.set(method, handler);
  }

  /** Run `action` only after a handler's response has been published. */
  afterResponse(method: string, action: () => void): void {
    this.#afterResponse.set(method, action);
  }

  /** Methods this endpoint can serve on the current connection. */
  capabilities(): string[] {
    return [...new Set([...this.#handlers.keys(), 'capabilities'])].sort();
  }

  /**
   * Ask the peer which methods it serves. After this resolves, outgoing requests
   * are restricted to the peer's advertised set (the `capabilities` method itself
   * is always allowed).
   */
  async negotiate(): Promise<{ local: string[]; remote: string[] }> {
    const local = this.capabilities();
    const response = await this.request('capabilities');
    let parsed: unknown;
    try {
      parsed = JSON.parse(response);
    } catch (error) {
      throw new Nip46Error('NIP-46 capability response is invalid', 'invalid_response', { cause: error });
    }
    const supported = parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>).supported
      : undefined;
    if (!Array.isArray(supported) || supported.length > 256 ||
        supported.some((method) => typeof method !== 'string' ||
          !/^[A-Za-z][A-Za-z0-9_.:/-]{0,127}$/.test(method))) {
      throw new Nip46Error('NIP-46 capability response is invalid', 'invalid_response');
    }
    const remote = [...new Set(supported as string[])].sort();
    this.#remoteCapabilities = new Set(remote);
    emitDebug(this.#debug, 'nostr.rpc', 'capabilities_negotiated', {
      local: local.length, remote: remote.length,
    }, 'info');
    return { local, remote };
  }

  remoteCapabilities(): string[] | undefined {
    return this.#remoteCapabilities ? [...this.#remoteCapabilities].sort() : undefined;
  }

  async respond(id: string, result: string): Promise<void> {
    if (!this.#unsubscribe) throw new Nip46Error('NIP-46 session is not started', 'not_connected');
    await this.#sendResponse({ id, result });
  }

  async #sendResponse(response: Nip46Response): Promise<void> {
    const payload = JSON.stringify(response);
    await this.channel.ready?.();
    if (!this.#unsubscribe) throw new Nip46Error('NIP-46 session closed while waiting for relays', 'closed');
    await this.channel.send(this.peerPubkey,
      utf8Size(payload) > this.#maxJsonBytes
        ? JSON.stringify({ id: response.id, error: 'Response too large' })
        : payload,
      this.relays);
  }

  async request(method: string, params: string[] = [], timeoutMs?: number): Promise<string> {
    if (!this.#unsubscribe) throw new Nip46Error('NIP-46 session is not started', 'not_connected');
    if (!method.trim() || method.length > 128) throw new Nip46Error('NIP-46 method is invalid', 'invalid_input');
    if (this.#remoteCapabilities && method !== 'capabilities' &&
        !this.#remoteCapabilities.has(method)) {
      throw new Nip46Error(`NIP-46 method is not agreed: ${method}`, 'not_agreed');
    }
    if (!Array.isArray(params) || params.length > 16 ||
        params.some((param) => typeof param !== 'string' || utf8Size(param) > this.#maxParamBytes)) {
      throw new Nip46Error('NIP-46 params are invalid', 'invalid_input');
    }
    const requestTimeoutMs = limit(timeoutMs, this.#requestTimeoutMs, 'NIP-46 request timeout');
    emitDebug(this.#debug, 'nostr.rpc', 'request_started', {
      method, params: params.length, timeoutMs: requestTimeoutMs,
    });
    return new Promise((resolve, reject) => {
      let settled = false;
      let id: string | undefined;
      const timer = setTimeout(() => {
        settled = true;
        if (id) this.#pending.delete(id);
        emitDebug(this.#debug, 'nostr.rpc', 'request_failed', { method, reason: 'timeout' }, 'warn');
        reject(new Nip46Error('NIP-46 request timed out', 'timeout'));
      }, requestTimeoutMs);
      void (async () => {
        try {
          await this.channel.ready?.();
          if (settled) return;
          if (!this.#unsubscribe) throw new Nip46Error('NIP-46 session closed while waiting for relays', 'closed');
          id = randomId();
          const payload = JSON.stringify({ id, method, params });
          if (utf8Size(payload) > this.#maxJsonBytes) {
            throw new Nip46Error('NIP-46 request is too large', 'invalid_input');
          }
          this.#pending.set(id, {
            resolve: (result) => {
              settled = true;
              emitDebug(this.#debug, 'nostr.rpc', 'request_succeeded', { method }, 'info');
              resolve(result);
            },
            reject: (error) => {
              settled = true;
              emitDebug(this.#debug, 'nostr.rpc', 'request_failed', {
                method, reason: error instanceof Nip46Error ? error.code : 'error',
              }, 'warn');
              reject(error);
            },
            timer,
          });
          await this.channel.send(this.peerPubkey, payload, this.relays);
        } catch (error) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (id) this.#pending.delete(id);
          emitDebug(this.#debug, 'nostr.rpc', 'request_failed', { method, reason: 'send' }, 'warn');
          reject(error);
        }
      })();
    });
  }

  setRelays(relays: string[]): void {
    const next = relayList(relays);
    if (JSON.stringify(next) === JSON.stringify(this.relays)) return;
    this.channel.setRelays?.(next);
    const previous = this.#unsubscribe;
    this.relays = next;
    emitDebug(this.#debug, 'nostr.rpc', 'relays_changed', { relays: next.length }, 'info');
    if (previous) {
      this.#unsubscribe = undefined;
      this.start();
      const timer = setTimeout(() => {
        this.#overlap.delete(previous);
        previous();
      }, 5_000);
      this.#overlap.set(previous, timer);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
  }

  close(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    for (const [unsubscribe, timer] of this.#overlap) {
      clearTimeout(timer);
      unsubscribe();
    }
    this.#overlap.clear();
    this.#afterResponse.clear();
    this.#receivedRequests.clear();
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Nip46Error('NIP-46 session closed', 'closed'));
    }
    this.#pending.clear();
    emitDebug(this.#debug, 'nostr.rpc', 'closed', undefined, 'info');
  }

  async #receive(payload: string): Promise<void> {
    if (!this.#unsubscribe) return;
    let value: Nip46Request & Nip46Response;
    try {
      value = parseRequest(payload, this.#maxJsonBytes, this.#maxParamBytes) as Nip46Request & Nip46Response;
    } catch {
      const parsed = parseResponse(payload, this.#maxJsonBytes);
      const pending = this.#pending.get(parsed.id);
      if (!pending) return;
      if (parsed.result === 'auth_url' && parsed.error) {
        let authUrl: URL;
        try {
          authUrl = new URL(parsed.error);
          if (!['http:', 'https:'].includes(authUrl.protocol) || authUrl.username || authUrl.password) {
            throw new Error('invalid auth URL');
          }
        } catch {
          clearTimeout(pending.timer);
          this.#pending.delete(parsed.id);
          pending.reject(new Nip46Error('NIP-46 authorization URL is invalid', 'invalid_response'));
          return;
        }
        clearTimeout(pending.timer);
        pending.timer = setTimeout(() => {
          if (this.#pending.get(parsed.id) !== pending) return;
          this.#pending.delete(parsed.id);
          pending.reject(new Nip46Error('NIP-46 authorization timed out', 'timeout'));
        }, this.#authTimeoutMs);
        this.onAuthUrl(parsed.error);
        return;
      }
      clearTimeout(pending.timer);
      this.#pending.delete(parsed.id);
      if (parsed.error) pending.reject(new Nip46Error(parsed.error, 'remote_error'));
      else if (parsed.result !== undefined) pending.resolve(parsed.result);
      else pending.reject(new Nip46Error('NIP-46 response has no result', 'invalid_response'));
      return;
    }

    if (!this.#receivedRequests.mark(`${this.peerPubkey}:${value.id}`)) return;

    let reply: Nip46Response;
    emitDebug(this.#debug, 'nostr.rpc', 'request_received', {
      method: value.method, params: value.params.length,
    });
    try {
      const handler = this.#handlers.get(value.method);
      if (handler) {
        const result = await handler(value.params, { id: value.id });
        if (typeof result !== 'string') {
          throw new Nip46Error('NIP-46 handler result is invalid', 'invalid_input');
        }
        reply = { id: value.id, result };
      } else if (value.method === 'capabilities') {
        reply = { id: value.id, result: JSON.stringify({ supported: this.capabilities() }) };
      } else {
        throw new Nip46Error(`Unknown method: ${value.method}`, 'invalid_input');
      }
    } catch (error) {
      reply = error instanceof Nip46AuthError
        ? { id: value.id, result: 'auth_url', error: error.message }
        : { id: value.id, error: error instanceof Error ? error.message : 'Request failed' };
    }
    await this.#sendResponse(reply);
    emitDebug(this.#debug, 'nostr.rpc', 'response_sent', {
      method: value.method, success: reply.error === undefined,
    });
    this.#afterResponse.get(value.method)?.();
  }
}
