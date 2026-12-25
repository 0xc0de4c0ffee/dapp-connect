/** Shared chunk-transfer types, validation helpers, and capacity budget. */

import type { Channel, PreparedEvent } from '../transport/channel.ts';
import type { RpcExchange } from '../rpc.ts';
import {
  MAX_CHUNK_BYTES,
  MAX_CHUNK_TRANSFERS,
  type ChunkDirection,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';

export const MAX_CHUNK_RAW = 32 * 1024;
export const DEFAULT_CHUNK_RAW = 32 * 1024;
export const TARGET_CHUNKS = 200;
export const MAX_READY_TIMEOUT_MS = 20_000;
export const STORED_LOOKUP_TIMEOUT_MS = 2_000;

export interface IncomingTransfer {
  key: string;
  direction: ChunkDirection;
  id: number;
  sha256: string;
  events: readonly string[];
  totalBytes: number;
  timeoutMs: number;
  parts: Map<number, Uint8Array>;
  received: number;
  bytes: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
  resolve: (bytes: Uint8Array) => void;
  reject: (error: Error) => void;
  completion: Promise<Uint8Array>;
}

export interface ExpectedChunk {
  transfer: IncomingTransfer;
  index: number;
}

export interface OutgoingTransfer {
  key: string;
  direction: ChunkDirection;
  id: number;
  sha256: string;
  prepared: readonly PreparedEvent[];
  totalBytes: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  readyRequestId?: number;
  published: boolean;
}

export interface ChunkOptions {
  channel: Channel;
  rpc: RpcExchange;
  now?: () => number;
  enabled: () => boolean;
  remote: () => string | undefined;
  relays: () => string[];
  hasInbound: (method: string) => boolean;
  hasOutbound: (method: string) => boolean;
  paddingBytes: () => number;
  /** Execute an already-validated application call once. */
  application: (request: SessionRequest) => Promise<SessionResponse>;
}

export class ChunkBudget {
  #incoming = 0;
  #outgoing = 0;
  #incomingBytes = 0;
  #outgoingBytes = 0;

  canAllocate(bytes: number): boolean {
    return this.#incoming + this.#outgoing < MAX_CHUNK_TRANSFERS &&
      this.#incomingBytes + this.#outgoingBytes + bytes <= MAX_CHUNK_BYTES;
  }

  addIncoming(bytes: number): void {
    this.#incoming++;
    this.#incomingBytes += bytes;
  }

  removeIncoming(bytes: number): void {
    this.#incoming--;
    this.#incomingBytes -= bytes;
  }

  addOutgoing(bytes: number): void {
    this.#outgoing++;
    this.#outgoingBytes += bytes;
  }

  removeOutgoing(bytes: number): void {
    this.#outgoing--;
    this.#outgoingBytes -= bytes;
  }
}

export function keyOf(direction: ChunkDirection, id: number, sha256: string): string {
  return `${direction}:${id}:${sha256}`;
}

export function transferKey(direction: ChunkDirection, id: number): string {
  return `${direction}:${id}`;
}

export function closedRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error('chunk payload is invalid');
  }
  return value as Record<string, unknown>;
}

export function invalid(code = -32602): { code: number; message: string } {
  return { code, message: 'chunk transfer is invalid' };
}

export function nowOf(options: ChunkOptions): number {
  return options.now?.() ?? Date.now();
}

export function paddingSuffix(options: ChunkOptions): string {
  const bytes = options.paddingBytes();
  return bytes === 0
    ? ''
    : `,"padding":"${'A'.repeat(Math.ceil(bytes * 4 / 3))}"`;
}

export function canSendRequest(options: ChunkOptions): boolean {
  return options.enabled() &&
    options.hasOutbound('session_chunk') &&
    options.hasInbound('session_chunk_ready');
}

export function canReceiveRequest(options: ChunkOptions): boolean {
  return options.enabled() &&
    options.hasInbound('session_chunk') &&
    options.hasOutbound('session_chunk_ready');
}

export const canSendResponse = canSendRequest;
export const canReceiveResponse = canReceiveRequest;
