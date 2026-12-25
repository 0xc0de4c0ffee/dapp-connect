import type { ReceiveMetadata } from '../transport/channel.ts';
import type { SessionRequest, SessionResponse } from '../wire/types.ts';
import { IncomingChunks } from './chunk-incoming.ts';
import { OutgoingChunks } from './chunk-outgoing.ts';
import {
  ChunkBudget,
  canReceiveRequest,
  canReceiveResponse,
  canSendRequest,
  canSendResponse,
  type ChunkOptions,
} from './chunk-types.ts';

export type { ChunkOptions } from './chunk-types.ts';

/**
 * Draft `session_chunk` / `session_chunk_ready` event-ID transfer facade.
 * Incoming staging and outgoing preparation/publish are separate collaborators
 * sharing one bounded transfer/capacity budget.
 */
export class Chunks {
  readonly #budget = new ChunkBudget();
  readonly #incoming: IncomingChunks;
  readonly #outgoing: OutgoingChunks;

  constructor(readonly options: ChunkOptions) {
    this.#incoming = new IncomingChunks(options, this.#budget);
    this.#outgoing = new OutgoingChunks(options, this.#budget);
  }

  get busy(): boolean {
    return this.#incoming.busy || this.#outgoing.busy;
  }

  canSendRequest(): boolean {
    return canSendRequest(this.options);
  }

  canReceiveRequest(): boolean {
    return canReceiveRequest(this.options);
  }

  canSendResponse(): boolean {
    return canSendResponse(this.options);
  }

  canReceiveResponse(): boolean {
    return canReceiveResponse(this.options);
  }

  sendRequest(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<SessionResponse> {
    return this.#outgoing.sendRequest(method, params, options);
  }

  prepareResponse(request: SessionRequest, response: SessionResponse): Promise<SessionResponse> {
    return this.#outgoing.prepareResponse(request, response);
  }

  maybeChunkResponse(request: SessionRequest, response: SessionResponse): Promise<SessionResponse> {
    return this.#outgoing.maybeChunkResponse(request, response);
  }

  receiveRequest(request: SessionRequest): Promise<SessionResponse> {
    return this.#incoming.receiveRequest(request);
  }

  receiveResponseHeader(record: Record<string, unknown>): boolean {
    return this.#incoming.receiveResponseHeader(record);
  }

  receiveChunk(sender: string, payload: string, metadata: ReceiveMetadata | undefined): void {
    this.#incoming.receiveChunk(sender, payload, metadata);
  }

  handleReady(request: SessionRequest): SessionResponse {
    return this.#outgoing.handleReady(request);
  }

  afterReady(readyRequestId: number): void {
    this.#outgoing.afterReady(readyRequestId);
  }

  cancelReady(readyRequestId: number): void {
    this.#outgoing.cancelReady(readyRequestId);
  }

  cancelResponse(id: number): void {
    this.#outgoing.cancelResponse(id);
  }

  clear(): void {
    this.#incoming.clear();
    this.#outgoing.clear();
  }
}
