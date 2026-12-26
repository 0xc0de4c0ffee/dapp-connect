/** Outgoing chunk request/response preparation and readiness publication. */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { PreparedEvent } from '../transport/channel.ts';
import { encodeBase64Url } from '../wire/base64url.ts';
import {
  CHUNK_PREFIX,
  CHUNK_TRANSFER_TTL_MS,
  MAX_CHUNK_BYTES,
  MAX_CHUNK_EVENTS,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';
import { isHex64, parseChunkReady } from '../wire/validation.ts';
import {
  DEFAULT_CHUNK_RAW,
  MAX_CHUNK_RAW,
  MAX_READY_TIMEOUT_MS,
  STORED_LOOKUP_TIMEOUT_MS,
  TARGET_CHUNKS,
  canSendRequest,
  canSendResponse,
  invalid,
  keyOf,
  nowOf,
  paddingSuffix,
  type ChunkBudget,
  type ChunkOptions,
  type OutgoingTransfer,
} from './chunk-types.ts';

export class OutgoingChunks {
  readonly #outgoing = new Map<string, OutgoingTransfer>();

  constructor(
    readonly options: ChunkOptions,
    readonly budget: ChunkBudget,
  ) {}

  get busy(): boolean {
    return this.#outgoing.size > 0;
  }

  #paddingSuffix(): string {
    return paddingSuffix(this.options);
  }

  /** The list itself must fit one event on the intersected relay set. */
  async #headerFits(remote: string, header: Record<string, unknown>): Promise<boolean> {
    const canSend = this.options.channel.canSend;
    if (!canSend) return true;
    const wire = `${JSON.stringify(header).slice(0, -1)}${this.#paddingSuffix()}}`;
    return await canSend.call(this.options.channel, remote, wire, this.options.relays());
  }

  async sendRequest(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<SessionResponse> {
    if (!canSendRequest(this.options)) throw new Error('chunk controls are not selected');
    const remote = this.options.remote();
    if (!remote) throw new Error('session is not active');
    const bytes = new TextEncoder().encode(JSON.stringify({
      method,
      ...(params === undefined ? {} : { params }),
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
    }));
    const timeoutMs = options.timeoutMs ?? CHUNK_TRANSFER_TTL_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
        timeoutMs > CHUNK_TRANSFER_TTL_MS) {
      throw new Error('chunk timeout is invalid');
    }
    const readyWait = Math.min(MAX_READY_TIMEOUT_MS, timeoutMs);
    const prepared = await this.#prepare(bytes, remote, timeoutMs);
    const descriptor = prepared.descriptor;
    if (!await this.#headerFits(remote, {
      id: Number.MAX_SAFE_INTEGER, method: 'session_chunk', params: descriptor,
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
    })) throw new Error('chunk header exceeds relay limits');
    let id: number | undefined;
    try {
      return await this.options.rpc.send(remote, 'session_chunk', descriptor, {
        ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
        timeoutMs: timeoutMs + readyWait + STORED_LOOKUP_TIMEOUT_MS,
        onId: (allocated) => {
          id = allocated;
          this.#registerOutgoing(
            'request', allocated, descriptor.sha256, prepared.events, bytes.length, timeoutMs,
          );
        },
      });
    } finally {
      if (id !== undefined) this.#dropOutgoing(keyOf('request', id, descriptor.sha256));
    }
  }

  /**
   * Convert a complete response into a chunk descriptor before publication.
   * The exact signed events are retained until matching readiness arrives.
   */
  async prepareResponse(
    request: SessionRequest,
    response: SessionResponse,
  ): Promise<SessionResponse> {
    if (!canSendResponse(this.options)) throw new Error('chunk controls are not selected');
    if (response.chunks !== undefined) return response;
    const remote = this.options.remote();
    if (!remote) throw new Error('session is not active');
    const bytes = new TextEncoder().encode(JSON.stringify(response.error
      ? { error: response.error }
      : { result: response.result }));
    const prepared = await this.#prepare(bytes, remote, CHUNK_TRANSFER_TTL_MS);
    if (!await this.#headerFits(remote, {
      id: request.id, chunks: prepared.descriptor,
    })) throw new Error('chunk header exceeds relay limits');
    this.#registerOutgoing(
      'response', request.id, prepared.descriptor.sha256, prepared.events, bytes.length,
      CHUNK_TRANSFER_TTL_MS,
    );
    return { id: request.id, chunks: prepared.descriptor };
  }

  /** Chunk only when one event cannot carry the response; never downgrade. */
  async maybeChunkResponse(
    request: SessionRequest,
    response: SessionResponse,
  ): Promise<SessionResponse> {
    if (request.method.startsWith('session_') && request.method !== 'session_chunk') {
      return response;
    }
    if (response.chunks !== undefined || !canSendResponse(this.options)) return response;
    const remote = this.options.remote();
    if (remote && this.options.channel.canSend) {
      const wire = response.error
        ? `{"id":${response.id},"error":${JSON.stringify(response.error)}${this.#paddingSuffix()}}`
        : `{"id":${response.id},"result":${JSON.stringify(response.result)}${this.#paddingSuffix()}}`;
      if (await this.options.channel.canSend(remote, wire, this.options.relays())) return response;
    }
    try {
      return await this.prepareResponse(request, response);
    } catch {
      return { id: request.id, error: { code: -32603, message: 'response chunking failed' } };
    }
  }

  /** Validate readiness against a pending prepared transfer. */
  handleReady(request: SessionRequest): SessionResponse {
    if (!this.options.enabled() || !this.options.hasInbound('session_chunk_ready')) {
      return { id: request.id, error: invalid(4100) };
    }
    let ready;
    try {
      ready = parseChunkReady(request.params);
    } catch {
      return { id: request.id, error: invalid() };
    }
    const transfer = this.#outgoing.get(keyOf(ready.direction, ready.id, ready.sha256));
    if (!transfer || transfer.published || transfer.readyRequestId !== undefined ||
        nowOf(this.options) >= transfer.deadline ||
        !this.options.hasOutbound('session_chunk')) {
      return { id: request.id, error: invalid() };
    }
    transfer.readyRequestId = request.id;
    return { id: request.id, result: true };
  }

  /** Publish exactly the pre-signed events after the ready reply is published. */
  afterReady(readyRequestId: number): void {
    const transfer = [...this.#outgoing.values()]
      .find((item) => item.readyRequestId === readyRequestId);
    if (!transfer || transfer.published) return;
    transfer.published = true;
    void this.#publish(transfer);
  }

  /** A ready response that failed to publish must not release chunks. */
  cancelReady(readyRequestId: number): void {
    const transfer = [...this.#outgoing.values()]
      .find((item) => item.readyRequestId === readyRequestId);
    if (transfer) delete transfer.readyRequestId;
  }

  /** Drop a prepared response whose header could not be published. */
  cancelResponse(id: number): void {
    for (const transfer of [...this.#outgoing.values()]) {
      if (transfer.direction === 'response' && transfer.id === id) {
        this.#dropOutgoing(transfer.key);
      }
    }
  }

  clear(): void {
    for (const transfer of [...this.#outgoing.values()]) {
      clearTimeout(transfer.timer);
      this.#outgoing.delete(transfer.key);
      this.budget.removeOutgoing(transfer.totalBytes);
    }
  }

  async #publish(transfer: OutgoingTransfer): Promise<void> {
    clearTimeout(transfer.timer);
    try {
      for (const prepared of transfer.prepared) {
        await this.options.channel.publishPrepared!(prepared);
      }
    } catch { /* No retry: the receiver fails the transfer at its deadline. */ }
    this.#dropOutgoing(transfer.key);
  }

  #registerOutgoing(
    direction: 'request' | 'response',
    id: number,
    sha256: string,
    prepared: readonly PreparedEvent[],
    totalBytes: number,
    timeoutMs: number,
  ): void {
    const key = keyOf(direction, id, sha256);
    if (this.#outgoing.has(key)) throw new Error('chunk transfer is duplicated');
    if (!this.budget.canAllocate(totalBytes)) throw new Error('chunk capacity is exhausted');
    const deadline = nowOf(this.options) + timeoutMs;
    const timer = setTimeout(() => {
      this.#dropOutgoing(key);
    }, timeoutMs);
    timer.unref?.();
    this.#outgoing.set(key, {
      key, direction, id, sha256, prepared, totalBytes,
      deadline, timer,
      published: false,
    });
    this.budget.addOutgoing(totalBytes);
  }

  #dropOutgoing(key: string): void {
    const transfer = this.#outgoing.get(key);
    if (!transfer) return;
    clearTimeout(transfer.timer);
    this.#outgoing.delete(key);
    this.budget.removeOutgoing(transfer.totalBytes);
  }

  async #prepare(
    bytes: Uint8Array,
    recipient: string,
    timeoutMs: number,
  ): Promise<{ descriptor: import('../wire/types.ts').ChunkRef; events: PreparedEvent[] }> {
    if (!bytes.length || bytes.length > MAX_CHUNK_BYTES) {
      throw new Error('chunk payload exceeds the byte limit');
    }
    const chunkSize = await this.#chunkSize(bytes, recipient);
    const parts: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      parts.push(bytes.slice(offset, Math.min(bytes.length, offset + chunkSize)));
    }
    if (parts.length > MAX_CHUNK_EVENTS) throw new Error('chunk payload needs too many events');
    const events: PreparedEvent[] = [];
    const ids = new Set<string>();
    for (const [index, part] of parts.entries()) {
      const prepared = await this.options.channel.prepareEvent!(
        recipient, `${CHUNK_PREFIX}${index}:${encodeBase64Url(part)}`, this.options.relays(),
      );
      if (typeof prepared?.id !== 'string' || !isHex64(prepared.id)) {
        throw new Error('chunk event ID is invalid');
      }
      if (ids.has(prepared.id)) throw new Error('chunk event IDs collided');
      ids.add(prepared.id);
      events.push(prepared);
    }
    return {
      descriptor: {
        events: events.map((event) => event.id),
        totalBytes: bytes.length,
        sha256: bytesToHex(sha256(bytes)),
        timeoutMs,
      },
      events,
    };
  }

  async #chunkSize(bytes: Uint8Array, recipient: string): Promise<number> {
    const minimum = Math.max(1, Math.ceil(bytes.length / MAX_CHUNK_EVENTS));
    if (minimum > MAX_CHUNK_RAW) throw new Error('chunk payload exceeds relay limits');
    const canSend = this.options.channel.canSend;
    if (!canSend) return Math.max(minimum, DEFAULT_CHUNK_RAW);
    const fits = async (size: number): Promise<boolean> =>
      await canSend.call(
        this.options.channel,
        recipient,
        `${CHUNK_PREFIX}${MAX_CHUNK_EVENTS - 1}:${encodeBase64Url(new Uint8Array(size))}`,
        this.options.relays(),
      );
    const preferred = Math.max(minimum, Math.ceil(bytes.length / TARGET_CHUNKS));
    const target = Math.min(MAX_CHUNK_RAW, Math.max(preferred, DEFAULT_CHUNK_RAW));
    // Fast path: 1 check when the preferred chunk size already fits relay limits,
    // avoiding ~14 full NIP-59 encrypt+sign passes on standard relays.
    if (await fits(target)) return target;
    if (!await fits(minimum)) throw new Error('chunk payload exceeds relay limits');
    let low = minimum;
    let high = target - 1;
    while (low < high) {
      const middle = Math.ceil((low + high + 1) / 2);
      if (await fits(middle)) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}
