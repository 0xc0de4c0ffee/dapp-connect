import {
  MAX_BATCH,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';
import type { ProviderEvent } from './provider-event.ts';
import { providerEvent } from './provider-event.ts';
import {
  isControlMethod, isMethodName, isSessionMethod,
  normalizeChainId, parseRequest,
} from '../wire/validation.ts';
import { toError } from '../errors.ts';
import type { MethodAdmission } from './selection.ts';
import type { SessionProfile } from '../profiles.ts';

export type Handler = (
  params: readonly unknown[] | Record<string, unknown> | undefined,
  context: { id: number; method: string; chainId?: number | `0x${string}` },
) => unknown | Promise<unknown>;

export const BATCH_EXCLUDED = new Set([
  'eth_requestAccounts', 'eth_subscribe', 'eth_unsubscribe',
  'wallet_connect', 'wallet_disconnect',
  // EIP-2255 request, wallet revoke extension, and ERC-7715 execution perms.
  'wallet_requestPermissions', 'wallet_revokePermissions',
  'wallet_requestExecutionPermissions', 'wallet_revokeExecutionPermission',
  // Non-standard wallet-side grant name kept defensive.
  'wallet_grantPermissions',
  'wallet_addEthereumChain', 'wallet_switchEthereumChain', 'wallet_sendCalls',
  'session_batch',
]);

/** A wholesale batch rejection is invalid params, not a handler failure. */
function invalidBatch(message: string): Error {
  const error = new Error(message) as Error & { code: number };
  error.code = -32602;
  return error;
}

/** Reject handler results that cannot be represented in a JSON response. */
function wireResult(value: unknown): unknown {
  if (value === undefined) throw new Error('handler returned no result');
  try {
    if (JSON.stringify(value) === undefined) {
      throw new Error('handler result is not serializable');
    }
  } catch {
    throw new Error('handler result is not serializable');
  }
  return value;
}

/** Application method registry and dispatch; owns no transport or session state. */
export class MethodRegistry {
  readonly #handlers = new Map<string, Handler>();
  #eventHandler: ((event: ProviderEvent) => void) | undefined;

  constructor(
    readonly profile: SessionProfile,
    readonly admission: MethodAdmission,
  ) {}

  handle(method: string, handler: Handler): void {
    if (!isMethodName(method) || isSessionMethod(method)) {
      throw new Error('method is reserved or invalid');
    }
    this.#handlers.set(method, handler);
  }

  onEvent(handler: (event: ProviderEvent) => void): void {
    this.#eventHandler = handler;
  }

  capabilities(): string[] {
    return [...this.#handlers.keys()].sort();
  }

  has(method: string): boolean {
    return this.#handlers.has(method);
  }

  acceptEvent(params: unknown): true {
    if (!this.profile.providerEvents) throw new Error('events require the EVM profile');
    const event = providerEvent(params);
    this.#eventHandler?.(event);
    return true;
  }

  async batch(request: SessionRequest): Promise<SessionResponse[]> {
    const params = request.params as Record<string, unknown> | undefined;
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
        Object.keys(params).some((key) => key !== 'requests')) {
      throw invalidBatch('batch is invalid');
    }
    const items = params.requests;
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_BATCH) {
      throw invalidBatch('batch is invalid');
    }
    let parsed: SessionRequest[];
    try {
      parsed = items.map(parseRequest);
    } catch {
      throw invalidBatch('batch item is invalid');
    }
    const ids = new Set<number>();
    for (const item of parsed) {
      if (ids.has(item.id) || isSessionMethod(item.method) ||
          BATCH_EXCLUDED.has(item.method) || !this.admission.hasInbound(item.method)) {
        throw invalidBatch('batch item is invalid');
      }
      ids.add(item.id);
    }
    const results: SessionResponse[] = [];
    for (const item of parsed) {
      const inherited = item.chainId === undefined && request.chainId !== undefined
        ? { ...item, chainId: request.chainId }
        : item;
      try {
        results.push({ id: inherited.id, result: wireResult(await this.call(inherited)) });
      } catch (error) {
        results.push({ id: inherited.id, error: toError(error) });
      }
    }
    return results;
  }

  async application(request: SessionRequest): Promise<SessionResponse> {
    if (!this.admission.hasInbound(request.method) || !this.#handlers.has(request.method)) {
      return { id: request.id, error: { code: 4100, message: 'Method is not selected' } };
    }
    try {
      return { id: request.id, result: wireResult(await this.call(request)) };
    } catch (error) {
      return { id: request.id, error: toError(error) };
    }
  }

  call(request: SessionRequest): Promise<unknown> {
    const handler = this.#handlers.get(request.method);
    if (!handler) throw new Error('method is not supported');
    const chainId = request.chainId;
    if (chainId !== undefined) normalizeChainId(chainId);
    return Promise.resolve(handler(request.params, {
      id: request.id, method: request.method,
      ...(chainId === undefined ? {} : { chainId }),
    }));
  }

}
