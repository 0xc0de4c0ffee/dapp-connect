import { nip19 } from 'nostr-tools';
import { isHex32 } from 'nostr-tools/utils';
import { utf8Size } from '../common/util.ts';
import {
  ERC_X_CONTROL_METHODS,
  type ErcXChainId,
  type ErcXError,
  type ErcXHex64,
  type ErcXRequest,
  type ErcXResponse,
} from './types.ts';

export function isErcXHex64(value: unknown): boolean {
  return typeof value === 'string' && isHex32(value);
}

/** Input-boundary helper. Protocol values always remain lowercase hex. */
export function normalizeErcXPublicKey(value: string): ErcXHex64 {
  if (isErcXHex64(value)) return value;
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === 'npub' && isErcXHex64(decoded.data)) return decoded.data;
  } catch { /* fall through */ }
  throw new Error('ERC-X public key is invalid');
}

export function isErcXSafeInteger(value: unknown, minimum = 1): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

export function resolveErcXChainContext(
  requestChain: ErcXChainId | undefined,
  providerChain: ErcXChainId | undefined,
  connectionChain: ErcXChainId,
): `0x${string}` {
  return normalizeErcXChainId(requestChain ?? providerChain ?? connectionChain);
}

export function normalizeErcXChainId(value: ErcXChainId): `0x${string}` {
  if (typeof value === 'number') {
    if (!isErcXSafeInteger(value)) throw new Error('ERC-X chain ID is invalid');
    return `0x${value.toString(16)}`;
  }
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)) {
    throw new Error('ERC-X chain ID is invalid');
  }
  const parsed = Number.parseInt(value.slice(2), 16);
  if (!isErcXSafeInteger(parsed)) throw new Error('ERC-X chain ID is invalid');
  return `0x${parsed.toString(16)}`;
}

export function isErcXControlMethod(method: string): boolean {
  return ERC_X_CONTROL_METHODS.includes(method);
}

/** The whole `session_` prefix is reserved control namespace, not only known controls. */
export function isErcXSessionMethod(method: string): boolean {
  return method.startsWith('session_');
}

export function isErcXMethodName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    utf8Size(value) <= 128;
}

export function parseErcXRequest(value: unknown): ErcXRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ERC-X request is invalid');
  }
  const input = value as Record<string, unknown>;
  if (!isErcXSafeInteger(input.id) || !isErcXMethodName(input.method)) {
    throw new Error('ERC-X request is invalid');
  }
  if (input.chainId !== undefined) normalizeErcXChainId(input.chainId as ErcXChainId);
  if (input.params !== undefined &&
      (!input.params || typeof input.params !== 'object')) {
    throw new Error('ERC-X request params are invalid');
  }
  if (input.padding !== undefined &&
      (typeof input.padding !== 'string' || utf8Size(input.padding) > 4096)) {
    throw new Error('ERC-X request padding is invalid');
  }
  return {
    id: input.id,
    method: input.method,
    ...(input.chainId === undefined ? {} : { chainId: input.chainId as ErcXChainId }),
    ...(input.params === undefined
      ? {}
      : { params: input.params as readonly unknown[] | Record<string, unknown> }),
    ...(input.padding === undefined ? {} : { padding: input.padding }),
  };
}

export function parseErcXResponse(value: unknown): ErcXResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ERC-X response is invalid');
  }
  const input = value as Record<string, unknown>;
  if (!isErcXSafeInteger(input.id)) throw new Error('ERC-X response is invalid');
  const hasResult = Object.hasOwn(input, 'result');
  const hasError = Object.hasOwn(input, 'error');
  if (hasResult === hasError) throw new Error('ERC-X response is invalid');
  if (input.padding !== undefined &&
      (typeof input.padding !== 'string' || utf8Size(input.padding) > 4096)) {
    throw new Error('ERC-X response padding is invalid');
  }
  if (hasError) {
    const error = input.error;
    if (!error || typeof error !== 'object' || Array.isArray(error) ||
        !Number.isInteger((error as Record<string, unknown>).code) ||
        typeof (error as Record<string, unknown>).message !== 'string' ||
        !(error as Record<string, unknown>).message) {
      throw new Error('ERC-X response error is invalid');
    }
    return {
      id: input.id,
      error: error as ErcXError,
      ...(input.padding === undefined ? {} : { padding: input.padding }),
    };
  }
  return {
    id: input.id,
    result: input.result,
    ...(input.padding === undefined ? {} : { padding: input.padding }),
  };
}
