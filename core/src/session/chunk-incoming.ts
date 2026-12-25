/** Incoming chunk staging, readiness handshake, and bounded reassembly. */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ReceiveMetadata } from '../transport/channel.ts';
import { decodeBase64Url } from '../wire/base64url.ts';
import {
  CHUNK_PREFIX,
  type ChunkDirection,
  type ChunkRef,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';
import {
  isSessionMethod,
  parseChunkRef,
  parseChunkResponse,
  parseRequest,
  parseResponse,
} from '../wire/validation.ts';
import {
  MAX_READY_TIMEOUT_MS,
  STORED_LOOKUP_TIMEOUT_MS,
  canReceiveRequest,
  canReceiveResponse,
  closedRecord,
  invalid,
  nowOf,
  transferKey,
  type ChunkBudget,
  type ChunkOptions,
  type ExpectedChunk,
  type IncomingTransfer,
} from './chunk-types.ts';

export class IncomingChunks {
  readonly #incoming = new Map<string, IncomingTransfer>();
  readonly #expected = new Map<string, ExpectedChunk>();

  constructor(
    readonly options: ChunkOptions,
    readonly budget: ChunkBudget,
  ) {}

  get busy(): boolean {
    return this.#incoming.size > 0;
  }

  /** Handle a `session_chunk` request; returns one ordinary or chunked reply. */
  async receiveRequest(request: SessionRequest): Promise<SessionResponse> {
    if (!canReceiveRequest(this.options)) {
      return { id: request.id, error: invalid(4100) };
    }
    let descriptor: ChunkRef;
    try {
      descriptor = parseChunkRef(request.params);
    } catch {
      return { id: request.id, error: invalid() };
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.#accept('request', request.id, descriptor);
    } catch (error) {
      return {
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error && error.message.includes('timed out')
            ? 'chunk transfer timed out'
            : 'chunk transfer failed',
        },
      };
    }
    let inner: SessionRequest;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const value = closedRecord(JSON.parse(text), ['method', 'params', 'chainId']);
      inner = parseRequest({ ...value, id: request.id });
      if (isSessionMethod(inner.method)) throw new Error('chunk payload cannot contain controls');
    } catch {
      return { id: request.id, error: invalid() };
    }
    try {
      return await this.options.application(inner);
    } catch {
      return { id: request.id, error: { code: -32603, message: 'application failed' } };
    }
  }

  /**
   * True when the record is a chunk header (valid or not), so caller must not
   * fall back to ordinary response parsing or protocol-close handling.
   */
  receiveResponseHeader(record: Record<string, unknown>): boolean {
    let parsed: { id: number; chunks: ChunkRef };
    try {
      parsed = parseChunkResponse(record);
    } catch {
      const id = record.id;
      if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 &&
          this.options.rpc.hasPending(id) && this.options.rpc.hold(id)) {
        this.options.rpc.rejectHeld(id, new Error('chunk response is invalid'));
      }
      return true;
    }
    const { id, chunks } = parsed;
    if (this.options.rpc.hasHeld(id)) return true;
    if (!this.options.rpc.hasPending(id)) return true;
    if (!this.options.rpc.hold(id)) return true;
    if (!canReceiveResponse(this.options)) {
      this.options.rpc.rejectHeld(id, new Error('chunk response is not selected'));
      return true;
    }
    const key = transferKey('response', id);
    if (this.#incoming.has(key)) return true;
    try {
      const transfer = this.#reserve('response', id, chunks);
      void this.#acceptReserved(transfer).then((bytes) => {
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          const value = closedRecord(JSON.parse(text), ['result', 'error', 'padding']);
          const hasResult = Object.hasOwn(value, 'result');
          const hasError = Object.hasOwn(value, 'error');
          if (hasResult === hasError) throw new Error('chunked response is invalid');
          const response = parseResponse({ ...value, id });
          this.options.rpc.resolveHeld(id, response);
        } catch (error) {
          this.options.rpc.rejectHeld(
            id, error instanceof Error ? error : new Error('chunk response is invalid'));
        }
      }, (error: Error) => {
        this.options.rpc.rejectHeld(id, error);
      });
    } catch {
      this.options.rpc.rejectHeld(id, new Error('chunk response is invalid'));
    }
    return true;
  }

  /** Route a `chunk:v1:` plaintext using its verified outer event ID. */
  receiveChunk(sender: string, payload: string, metadata: ReceiveMetadata | undefined): void {
    if (!this.options.enabled() || !metadata) return;
    const remote = this.options.remote();
    if (!remote || sender !== remote) return;
    const expected = this.#expected.get(metadata.eventId);
    if (!expected) return;
    const transfer = expected.transfer;
    if (transfer.settled) return;
    if (metadata.expiresAt !== undefined &&
        metadata.expiresAt * 1_000 <= nowOf(this.options)) {
      this.#finishIncoming(transfer, new Error('chunk is expired'));
      return;
    }
    if (transfer.parts.has(expected.index)) return;
    if (!payload.startsWith(CHUNK_PREFIX)) {
      this.#finishIncoming(transfer, new Error('chunk plaintext is invalid'));
      return;
    }
    let bytes: Uint8Array;
    try {
      const body = payload.slice(CHUNK_PREFIX.length);
      const colon = body.indexOf(':');
      if (colon <= 0) throw new Error('chunk index is missing');
      const indexText = body.slice(0, colon);
      if (!/^(0|[1-9][0-9]*)$/.test(indexText) ||
          Number(indexText) !== expected.index) {
        throw new Error('chunk index does not match');
      }
      const data = body.slice(colon + 1);
      if (!data) throw new Error('chunk is empty');
      bytes = decodeBase64Url(data);
      if (!bytes.length) throw new Error('chunk is empty');
    } catch {
      this.#finishIncoming(transfer, new Error('chunk is invalid'));
      return;
    }
    if (transfer.bytes + bytes.length > transfer.totalBytes) {
      this.#finishIncoming(transfer, new Error('chunk exceeds the descriptor'));
      return;
    }
    transfer.parts.set(expected.index, bytes);
    transfer.received++;
    transfer.bytes += bytes.length;
    if (transfer.received !== transfer.events.length) return;
    const assembled = new Uint8Array(transfer.bytes);
    let offset = 0;
    for (let index = 0; index < transfer.events.length; index++) {
      const part = transfer.parts.get(index)!;
      assembled.set(part, offset);
      offset += part.length;
    }
    if (assembled.length !== transfer.totalBytes ||
        bytesToHex(sha256(assembled)) !== transfer.sha256) {
      this.#finishIncoming(transfer, new Error('chunk hash does not match'));
      return;
    }
    this.#finishIncoming(transfer, undefined, assembled);
  }

  clear(): void {
    for (const transfer of [...this.#incoming.values()]) {
      this.#finishIncoming(transfer, new Error('session is closed'));
    }
    this.#expected.clear();
  }

  #reserve(
    direction: ChunkDirection,
    id: number,
    descriptor: ChunkRef,
  ): IncomingTransfer {
    const key = transferKey(direction, id);
    if (this.#incoming.has(key)) throw new Error('chunk transfer is duplicated');
    if (!this.budget.canAllocate(descriptor.totalBytes)) {
      throw new Error('chunk capacity is exhausted');
    }
    for (const eventId of descriptor.events) {
      if (this.#expected.has(eventId)) throw new Error('chunk event ID is duplicated');
    }
    let resolve!: (bytes: Uint8Array) => void;
    let reject!: (error: Error) => void;
    const completion = new Promise<Uint8Array>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    completion.catch(() => undefined);
    const timer = setTimeout(() => {
      this.#expireIncoming(transfer);
    }, descriptor.timeoutMs);
    timer.unref?.();
    const transfer: IncomingTransfer = {
      key, direction, id, sha256: descriptor.sha256, events: descriptor.events,
      totalBytes: descriptor.totalBytes, timeoutMs: descriptor.timeoutMs,
      parts: new Map(), received: 0, bytes: 0,
      deadline: nowOf(this.options) + descriptor.timeoutMs, timer, settled: false,
      resolve, reject, completion,
    };
    this.#incoming.set(key, transfer);
    this.budget.addIncoming(descriptor.totalBytes);
    descriptor.events.forEach((eventId, index) => {
      this.#expected.set(eventId, { transfer, index });
    });
    return transfer;
  }

  async #accept(
    direction: ChunkDirection,
    id: number,
    descriptor: ChunkRef,
  ): Promise<Uint8Array> {
    return await this.#acceptReserved(this.#reserve(direction, id, descriptor));
  }

  async #acceptReserved(transfer: IncomingTransfer): Promise<Uint8Array> {
    if (!this.options.hasOutbound('session_chunk_ready')) {
      this.#finishIncoming(transfer, new Error('chunk readiness is not selected'));
      throw new Error('chunk readiness is not selected');
    }
    const remote = this.options.remote();
    if (!remote) {
      this.#finishIncoming(transfer, new Error('session is not active'));
      throw new Error('session is not active');
    }
    try {
      await this.options.channel.ready?.();
    } catch (error) {
      this.#finishIncoming(transfer,
        error instanceof Error ? error : new Error('chunk readiness failed'));
      throw error;
    }
    if (transfer.settled) throw new Error('chunk transfer timed out');
    const remaining = transfer.deadline - nowOf(this.options);
    if (remaining <= 0) {
      this.#finishIncoming(transfer, new Error('chunk transfer timed out'));
      throw new Error('chunk transfer timed out');
    }
    try {
      const response = await this.options.rpc.send(remote, 'session_chunk_ready', {
        direction: transfer.direction, id: transfer.id, sha256: transfer.sha256,
      }, {
        timeoutMs: Math.max(1, Math.min(MAX_READY_TIMEOUT_MS, remaining)),
      });
      if (response.error || response.result !== true) {
        throw new Error('chunk readiness failed');
      }
    } catch (error) {
      this.#finishIncoming(transfer,
        error instanceof Error ? error : new Error('chunk readiness failed'));
      throw error;
    }
    return await transfer.completion;
  }

  #expireIncoming(transfer: IncomingTransfer): void {
    if (transfer.settled) return;
    const query = this.options.channel.queryStored;
    if (!query) {
      this.#finishIncoming(transfer, new Error('chunk transfer timed out'));
      return;
    }
    const timeoutMs = Math.max(1, Math.min(transfer.timeoutMs, STORED_LOOKUP_TIMEOUT_MS));
    void query.call(
      this.options.channel,
      this.options.relays(),
      [...transfer.events],
      timeoutMs,
    ).then((results) => {
      for (const result of results) {
        this.receiveChunk(result.sender, result.plaintext, result.metadata);
      }
      this.#finishIncoming(transfer, new Error('chunk transfer timed out'));
    }).catch(() => {
      this.#finishIncoming(transfer, new Error('chunk transfer timed out'));
    });
  }

  #finishIncoming(
    transfer: IncomingTransfer,
    error?: Error,
    bytes?: Uint8Array,
  ): void {
    if (transfer.settled) return;
    transfer.settled = true;
    clearTimeout(transfer.timer);
    this.#incoming.delete(transfer.key);
    this.budget.removeIncoming(transfer.totalBytes);
    for (const eventId of transfer.events) {
      const expected = this.#expected.get(eventId);
      if (expected?.transfer === transfer) this.#expected.delete(eventId);
    }
    transfer.parts.clear();
    if (error) transfer.reject(error);
    else transfer.resolve(bytes!);
  }
}
