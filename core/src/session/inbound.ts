import { randomBytes } from '@noble/hashes/utils.js';
import type { Channel, ReceiveMetadata } from '../transport/channel.ts';
import { encodeBase64Url } from '../wire/base64url.ts';
import { CHUNK_PREFIX, type SessionRequest, type SessionResponse } from '../wire/types.ts';
import { isControlMethod, parseRequest } from '../wire/validation.ts';
import type { SessionState } from './types.ts';
import type { RpcExchange } from '../rpc.ts';
import {
  BurnedInvite, DropRequest, ProtocolError, toError,
} from '../errors.ts';

export interface InboundHooks {
  channel: Channel;
  rpc: RpcExchange;
  paddingBytes: number;
  status: () => SessionState['status'];
  remote: () => string | undefined;
  reconnectRemote: () => string | undefined;
  relays: () => string[];
  allowConnecting: (sender: string, method: string) => boolean;
  bufferEarly: (sender: string, payload: string) => void;
  attempt: () => string | undefined;
  invoke: (sender: string, request: SessionRequest) => Promise<SessionResponse>;
  afterPublish: (request: SessionRequest, response: SessionResponse, attempt: string | undefined) => void;
  onPublishFailure: (request: SessionRequest, attempt: string | undefined) => void;
  onBurnedInvite: () => void;
  onProtocolError: () => void;
  onTraffic: () => void;
  /** Route a non-JSON chunk plaintext with its verified outer metadata. */
  receiveChunk?: (sender: string, payload: string, metadata: ReceiveMetadata | undefined) => void;
  /** True when a `{id, chunks}` response was consumed or locally failed. */
  receiveChunkResponse?: (record: Record<string, unknown>) => boolean;
}

/**
 * Inbound wire path: parse, sender-relevant filtering, request dispatch, and
 * response publish. Session-specific control semantics stay in the endpoint
 * through the hooks; this class owns no pairing or reconnect transitions.
 */
export class Inbound {
  #inflight = 0;
  constructor(readonly hooks: InboundHooks) {}

  get inflight(): number { return this.#inflight; }

  #parseRecord(payload: string): Record<string, unknown> | undefined {
    let value: unknown;
    try { value = JSON.parse(payload); } catch {
      if (this.hooks.status() === 'active') this.hooks.onProtocolError();
      return undefined;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (this.hooks.status() === 'active') this.hooks.onProtocolError();
      return undefined;
    }
    return value as Record<string, unknown>;
  }

  #receiveResponse(sender: string, record: Record<string, unknown>): void {
    const remote = this.hooks.remote();
    if (!remote || sender !== remote) return;
    try {
      if (!this.hooks.rpc.receiveResponse(record)) this.hooks.onProtocolError();
    } catch {
      this.hooks.onProtocolError();
    }
  }

  async receive(
    sender: string,
    payload: string,
    metadata?: ReceiveMetadata,
  ): Promise<void> {
    const remote = this.hooks.remote();
    if (this.hooks.status() === 'active' && sender !== remote) return;
    if (this.hooks.status() === 'active') this.hooks.onTraffic();
    // Chunk plaintext is not JSON-RPC. Route it before parsing so an
    // unlisted or malformed chunk never closes the session or caches state.
    if (payload.startsWith(CHUNK_PREFIX)) {
      this.hooks.receiveChunk?.(sender, payload, metadata);
      return;
    }
    const record = this.#parseRecord(payload);
    if (!record) return;
    if (!Object.hasOwn(record, 'method')) {
      if (Object.hasOwn(record, 'chunks') &&
          sender === this.hooks.remote() &&
          this.hooks.receiveChunkResponse?.(record)) return;
      this.#receiveResponse(sender, record);
      return;
    }
    await this.#receiveRequest(sender, payload, record);
  }

  async #receiveRequest(
    sender: string,
    payload: string,
    record: Record<string, unknown>,
  ): Promise<void> {
    const remote = this.hooks.remote();
    if (this.hooks.status() === 'active' && sender !== remote) return;
    if (this.hooks.status() === 'reconnecting' && sender !== remote &&
        sender !== this.hooks.reconnectRemote()) return;
    let request: SessionRequest;
    try {
      request = parseRequest(record);
    } catch {
      if (this.hooks.status() === 'active' && sender === remote &&
          Object.hasOwn(record, 'chainId')) {
        const withoutChain = { ...record };
        delete withoutChain.chainId;
        let chainCandidate: SessionRequest | undefined;
        try {
          chainCandidate = parseRequest(withoutChain);
        } catch { /* Other malformed members still trigger protocol close. */ }
        if (chainCandidate !== undefined) {
          if (this.hooks.rpc.requests.markReceived(sender, chainCandidate.id)) {
            await this.publish(sender, chainCandidate, {
              id: chainCandidate.id,
              error: { code: -32602, message: 'chain ID is invalid' },
            });
          }
          return;
        }
      }
      if (this.hooks.status() === 'active') this.hooks.onProtocolError();
      return;
    }
    if (this.hooks.status() === 'connecting' && !this.hooks.allowConnecting(sender, request.method)) {
      this.hooks.bufferEarly(sender, payload);
      return;
    }
    // `session_connect` while connecting is one-shot via the secret claim;
    // skipping dedupe there prevents unauthenticated floods from filling the
    // table. After activation, replay a duplicate connect through dedupe so a
    // late stored copy cannot close a live session.
    const connectingConnect = this.hooks.status() === 'connecting' &&
      request.method === 'session_connect';
    if (!connectingConnect && !this.hooks.rpc.requests.markReceived(sender, request.id)) return;
    // Application execution and handler-driven batch work block reconnect;
    // other controls dispatch inline.
    const inflight = !isControlMethod(request.method) ||
      request.method === 'session_batch' ||
      request.method === 'session_chunk';
    if (inflight) this.#inflight++;
    let response: SessionResponse;
    try {
      response = await this.hooks.invoke(sender, request);
    } catch (error) {
      if (error instanceof BurnedInvite) {
        this.hooks.onBurnedInvite();
        return;
      }
      if (error instanceof DropRequest) return;
      if (error instanceof ProtocolError) {
        this.hooks.onProtocolError();
        return;
      }
      response = { id: request.id, error: toError(error) };
    } finally {
      if (inflight) this.#inflight--;
    }
    await this.publish(sender, request, response);
  }

  async publish(sender: string, request: SessionRequest, response: SessionResponse): Promise<void> {
    const wireResponse = this.hooks.paddingBytes === 0
      ? response
      : {
          ...response,
          padding: encodeBase64Url(randomBytes(this.hooks.paddingBytes)),
        };
    // The pairing attempt is captured before the awaited publish; a delayed
    // resolution from an expired attempt must not touch its replacement.
    const attempt = this.hooks.attempt();
    let wire: string;
    try {
      wire = JSON.stringify(wireResponse);
    } catch {
      // A non-serializable handler result must not silently drop the response.
      wire = JSON.stringify({
        id: response.id,
        error: { code: -32603, message: 'response is not serializable' },
      });
    }
    try {
      await this.hooks.channel.send(sender, wire, this.hooks.relays());
    } catch {
      // A failed response publish is transient, never a protocol error.
      this.hooks.onPublishFailure(request, attempt);
      return;
    }
    this.hooks.afterPublish(request, response, attempt);
  }
}
