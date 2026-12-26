import { nip19 } from 'nostr-tools';
import { isHex32 } from 'nostr-tools/utils';
import { utf8Size } from '../common/util.ts';
import {
  CONTROL_METHODS,
  MAX_CHUNK_BYTES,
  MAX_CHUNK_EVENTS,
  MAX_METHODS,
  MAX_RETENTION_SECONDS,
  MIN_CHUNK_TIMEOUT_MS,
  CHUNK_TRANSFER_TTL_MS,
  type ChainId,
  type ChunkDirection,
  type ChunkReady,
  type ChunkRef,
  type Envelope,
  type Retention,
  type SessionError,
  type Hex64,
  type SessionRequest,
  type SessionResponse,
} from './types.ts';

export function isHex64(value: unknown): boolean {
  return typeof value === 'string' && isHex32(value);
}

/** 64-byte lowercase hex encoding used for hybrid `k1_32B || pq_digest_32B` keys. */
export function isHex128(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{128}$/.test(value);
}

/** Input-boundary helper. Protocol values always remain lowercase hex. */
export function normalizePublicKey(value: string): Hex64 {
  if (isHex64(value)) return value;
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === 'npub' && isHex64(decoded.data)) return decoded.data;
  } catch { /* fall through */ }
  throw new Error('public key is invalid');
}

export function isSafeInteger(value: unknown, minimum = 1): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

export function resolveChainContext(
  requestChain: ChainId | undefined,
  providerChain: ChainId | undefined,
  connectionChain: ChainId,
): `0x${string}` {
  return normalizeChainId(requestChain ?? providerChain ?? connectionChain);
}

export function normalizeChainId(value: ChainId): `0x${string}` {
  if (typeof value === 'number') {
    if (!isSafeInteger(value)) throw new Error('chain ID is invalid');
    return `0x${value.toString(16)}`;
  }
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)) {
    throw new Error('chain ID is invalid');
  }
  const parsed = Number.parseInt(value.slice(2), 16);
  if (!isSafeInteger(parsed)) throw new Error('chain ID is invalid');
  return `0x${parsed.toString(16)}`;
}

export function isControlMethod(method: string): boolean {
  return CONTROL_METHODS.includes(method);
}

/** The whole `session_` prefix is reserved control namespace, not only known controls. */
export function isSessionMethod(method: string): boolean {
  return method.startsWith('session_');
}

export function isMethodName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    utf8Size(value) <= 128;
}

export function parseRequest(value: unknown): SessionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('request is invalid');
  }
  const input = value as Record<string, unknown>;
  if (!isSafeInteger(input.id) || !isMethodName(input.method)) {
    throw new Error('request is invalid');
  }
  if (input.chainId !== undefined) normalizeChainId(input.chainId as ChainId);
  if (input.params !== undefined &&
      (!input.params || typeof input.params !== 'object')) {
    throw new Error('request params are invalid');
  }
  if (input.padding !== undefined &&
      (typeof input.padding !== 'string' || utf8Size(input.padding) > 4096)) {
    throw new Error('request padding is invalid');
  }
  return {
    id: input.id,
    method: input.method,
    ...(input.chainId === undefined ? {} : { chainId: input.chainId as ChainId }),
    ...(input.params === undefined
      ? {}
      : { params: input.params as readonly unknown[] | Record<string, unknown> }),
    ...(input.padding === undefined ? {} : { padding: input.padding }),
  };
}

export function parseResponse(value: unknown): SessionResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('response is invalid');
  }
  const input = value as Record<string, unknown>;
  if (!isSafeInteger(input.id)) throw new Error('response is invalid');
  if (Object.hasOwn(input, 'chunks')) throw new Error('response is invalid');
  const hasResult = Object.hasOwn(input, 'result');
  const hasError = Object.hasOwn(input, 'error');
  if (hasResult === hasError) throw new Error('response is invalid');
  if (input.padding !== undefined &&
      (typeof input.padding !== 'string' || utf8Size(input.padding) > 4096)) {
    throw new Error('response padding is invalid');
  }
  if (hasError) {
    const error = input.error;
    if (!error || typeof error !== 'object' || Array.isArray(error) ||
        !Number.isSafeInteger((error as Record<string, unknown>).code) ||
        typeof (error as Record<string, unknown>).message !== 'string' ||
        !(error as Record<string, unknown>).message) {
      throw new Error('response error is invalid');
    }
    return {
      id: input.id,
      error: error as SessionError,
      ...(input.padding === undefined ? {} : { padding: input.padding }),
    };
  }
  return {
    id: input.id,
    result: input.result,
    ...(input.padding === undefined ? {} : { padding: input.padding }),
  };
}

export function parseChunkRef(value: unknown): ChunkRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('chunk reference is invalid');
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) =>
    !['events', 'totalBytes', 'sha256', 'timeoutMs'].includes(key))) {
    throw new Error('chunk reference is invalid');
  }
  const events = input.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_CHUNK_EVENTS ||
      events.some((event) => !isHex64(event)) ||
      new Set(events).size !== events.length ||
      !isSafeInteger(input.totalBytes) || (input.totalBytes as number) > MAX_CHUNK_BYTES ||
      !isHex64(input.sha256) ||
      !isSafeInteger(input.timeoutMs) ||
      (input.timeoutMs as number) < MIN_CHUNK_TIMEOUT_MS ||
      (input.timeoutMs as number) > CHUNK_TRANSFER_TTL_MS) {
    throw new Error('chunk reference is invalid');
  }
  // Every chunk carries at least one raw byte.
  if (events.length > (input.totalBytes as number)) {
    throw new Error('chunk reference is invalid');
  }
  return {
    events: events as string[],
    totalBytes: input.totalBytes as number,
    sha256: input.sha256 as string,
    timeoutMs: input.timeoutMs as number,
  };
}

/** A response carrying a chunk descriptor; ordinary `parseResponse` stays strict. */
export function parseChunkResponse(value: unknown): { id: number; chunks: ChunkRef } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('chunk response is invalid');
  }
  const input = value as Record<string, unknown>;
  if (!isSafeInteger(input.id) ||
      Object.keys(input).some((key) => !['id', 'chunks', 'padding'].includes(key))) {
    throw new Error('chunk response is invalid');
  }
  if (input.padding !== undefined &&
      (typeof input.padding !== 'string' || utf8Size(input.padding) > 4096)) {
    throw new Error('chunk response is invalid');
  }
  return { id: input.id, chunks: parseChunkRef(input.chunks) };
}

export function parseChunkDirection(value: unknown): ChunkDirection {
  if (value !== 'request' && value !== 'response') {
    throw new Error('chunk direction is invalid');
  }
  return value;
}

export function parseChunkReady(value: unknown): ChunkReady {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('chunk readiness is invalid');
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['direction', 'id', 'sha256'].includes(key)) ||
      !isSafeInteger(input.id) || !isHex64(input.sha256)) {
    throw new Error('chunk readiness is invalid');
  }
  return {
    direction: parseChunkDirection(input.direction),
    id: input.id,
    sha256: input.sha256 as string,
  };
}

export function asMethods(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_METHODS ||
      value.some((item) => !isMethodName(item)) ||
      new Set(value).size !== value.length) {
    throw new Error('methods are invalid');
  }
  return [...value].sort();
}

/** Validate a session-selected envelope/retention pair. */
export function validateEnvelope(
  envelope: unknown,
  retention: unknown,
): { envelope: Envelope; retention: Retention } {
  if (envelope !== 'nip59' && envelope !== 'nip44') {
    throw new Error('envelope is invalid');
  }
  if (!Number.isSafeInteger(retention) || (retention as number) < 0 ||
      (retention as number) > MAX_RETENTION_SECONDS) {
    throw new Error('retention is invalid');
  }
  if (envelope === 'nip44' && retention !== 0) {
    throw new Error('direct mode requires retention=0');
  }
  return { envelope, retention: retention as Retention };
}
