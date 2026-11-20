import {
  ERC_X_MAX_BATCH,
  type ErcXChainId,
  type ErcXProviderEvent,
  type ErcXRequest,
  type ErcXResponse,
} from './types.ts';
import {
  isErcXControlMethod, isErcXMethodName, isErcXSessionMethod,
  normalizeErcXChainId, parseErcXRequest,
} from './validation.ts';
import type { ErcXHandler } from './session-types.ts';
import { BATCH_EXCLUDED, toError } from './session-utils.ts';
import type { MethodAdmission } from './session-selection.ts';

/** Application method registry and dispatch; owns no transport or session state. */
export class ErcXMethodRegistry {
  readonly #handlers = new Map<string, ErcXHandler>();
  #eventHandler: ((event: ErcXProviderEvent) => void) | undefined;

  constructor(
    readonly profile: 'web3' | 'dapp' | 'whisper',
    readonly admission: MethodAdmission,
  ) {}

  handle(method: string, handler: ErcXHandler): void {
    if (!isErcXMethodName(method) || isErcXSessionMethod(method)) {
      throw new Error('ERC-X method is reserved or invalid');
    }
    this.#handlers.set(method, handler);
  }

  onEvent(handler: (event: ErcXProviderEvent) => void): void {
    this.#eventHandler = handler;
  }

  capabilities(): string[] {
    return [...this.#handlers.keys()].sort();
  }

  has(method: string): boolean {
    return this.#handlers.has(method);
  }

  acceptEvent(params: unknown): true {
    if (this.profile === 'whisper') throw new Error('ERC-X events require the EVM profile');
    const event = providerEvent(params);
    this.#eventHandler?.(event);
    return true;
  }

  async batch(request: ErcXRequest): Promise<ErcXResponse[]> {
    const params = request.params as Record<string, unknown> | undefined;
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
        Object.keys(params).some((key) => key !== 'requests')) {
      throw new Error('ERC-X batch is invalid');
    }
    const items = params.requests;
    if (!Array.isArray(items) || items.length < 1 || items.length > ERC_X_MAX_BATCH) {
      throw new Error('ERC-X batch is invalid');
    }
    const parsed = items.map(parseErcXRequest);
    const ids = new Set<number>();
    for (const item of parsed) {
      if (ids.has(item.id) || isErcXSessionMethod(item.method) ||
          BATCH_EXCLUDED.has(item.method) || !this.admission.hasInbound(item.method)) {
        throw new Error('ERC-X batch item is invalid');
      }
      ids.add(item.id);
    }
    const results: ErcXResponse[] = [];
    for (const item of parsed) {
      const inherited = item.chainId === undefined && request.chainId !== undefined
        ? { ...item, chainId: request.chainId }
        : item;
      try {
        const result = await this.call(inherited);
        // JSON has no undefined; keep the Response union valid.
        results.push({ id: inherited.id, result: result === undefined ? null : result });
      } catch (error) {
        results.push({ id: inherited.id, error: toError(error) });
      }
    }
    return results;
  }

  async application(request: ErcXRequest): Promise<ErcXResponse> {
    if (!this.admission.hasInbound(request.method) || !this.#handlers.has(request.method)) {
      return { id: request.id, error: { code: 4100, message: 'Method is not selected' } };
    }
    try {
      const result = await this.call(request);
      // JSON has no undefined; omit would violate the Response union.
      return { id: request.id, result: result === undefined ? null : result };
    } catch (error) {
      return { id: request.id, error: toError(error) };
    }
  }

  call(request: ErcXRequest): Promise<unknown> {
    const handler = this.#handlers.get(request.method);
    if (!handler) throw new Error('ERC-X method is not supported');
    const chainId = request.chainId;
    if (chainId !== undefined) normalizeErcXChainId(chainId);
    return Promise.resolve(handler(request.params, {
      id: request.id, method: request.method,
      ...(chainId === undefined ? {} : { chainId }),
    }));
  }

}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function providerChainId(value: unknown): `0x${string}` {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('ERC-X event is invalid');
  }
  return normalizeErcXChainId(value as ErcXChainId);
}

export function providerEvent(value: unknown): ErcXProviderEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ERC-X event is invalid');
  }
  const input = value as { name?: unknown; value?: unknown };
  if (Object.keys(input).some((key) => key !== 'name' && key !== 'value')) {
    throw new Error('ERC-X event is invalid');
  }
  switch (input.name) {
    case 'connect': {
      const event = input.value;
      if (!event || typeof event !== 'object' || Array.isArray(event) ||
          Object.keys(event).some((key) => key !== 'chainId')) {
        throw new Error('ERC-X event is invalid');
      }
      return {
        name: 'connect',
        value: { chainId: providerChainId((event as { chainId?: unknown }).chainId) },
      };
    }
    case 'chainChanged':
      return { name: 'chainChanged', value: providerChainId(input.value) };
    case 'accountsChanged': {
      if (!Array.isArray(input.value) || input.value.length > 64 ||
          input.value.some((account) => typeof account !== 'string' || !ADDRESS.test(account))) {
        throw new Error('ERC-X event is invalid');
      }
      return { name: 'accountsChanged', value: [...input.value] };
    }
    case 'disconnect': {
      const error = input.value as { code?: unknown; message?: unknown; data?: unknown };
      if (!error || typeof error !== 'object' || Array.isArray(error) ||
          Object.keys(error).some((key) => key !== 'code' && key !== 'message' && key !== 'data') ||
          !Number.isInteger(error.code) || typeof error.message !== 'string' || !error.message) {
        throw new Error('ERC-X event is invalid');
      }
      return {
        name: 'disconnect',
        value: {
          code: error.code,
          message: error.message,
          ...(error.data === undefined ? {} : { data: error.data }),
        },
      };
    }
    case 'message': {
      const message = input.value as { type?: unknown; data?: unknown };
      if (!message || typeof message !== 'object' || Array.isArray(message) ||
          Object.keys(message).some((key) => key !== 'type' && key !== 'data') ||
          typeof message.type !== 'string' || !message.type || !('data' in message)) {
        throw new Error('ERC-X event is invalid');
      }
      return { name: 'message', value: { type: message.type, data: message.data } };
    }
    default:
      throw new Error('ERC-X event is invalid');
  }
}
