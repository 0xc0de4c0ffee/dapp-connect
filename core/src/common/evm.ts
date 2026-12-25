/** Shared EVM provider request codec used by DappConnect and the WC bridge. */

export interface EvmRequestArguments {
  method: string;
  params?: readonly unknown[] | object;
}
export interface EvmProviderError extends Error { code: number; data?: unknown }
export type EvmAccounts = string[];

/** Optional per-request context supplied by bridges such as WalletConnect. */
export interface EvmRequestContext {
  /** EVM chain the request is bound to; hosts must not silently use another chain. */
  chainId?: `0x${string}`;
}

/** Minimal provider contract; implementations own transport and authorization. */
export interface EvmRequester {
  request(request: EvmRequestArguments, context?: EvmRequestContext): Promise<unknown>;
}

export interface EvmHandlerContext {
  id: string;
  method: string;
  /** Effective chain for ERC-X handlers; absent for NIP-46 JSON-only handlers. */
  chainId?: number | `0x${string}`;
}

export type EvmHandler = (
  params: readonly unknown[] | object,
  context: EvmHandlerContext,
) => unknown | Promise<unknown>;

const EVM_CHAIN_ID = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function parseEvmRequest(value: unknown): EvmRequestArguments {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EVM request is invalid');
  }
  const { method, params } = value as Record<string, unknown>;
  if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{0,127}$/.test(method)) {
    throw new Error('EVM request method is invalid');
  }
  if (params !== undefined && (!params || typeof params !== 'object')) {
    throw new Error('EVM request params are invalid');
  }
  return { method, ...(params === undefined ? {} : { params: params as readonly unknown[] | object }) };
}

export function encodeEvmParams(params: EvmRequestArguments['params']): string {
  const encoded = JSON.stringify(params ?? []);
  if (encoded === undefined) throw new Error('EVM request params are not JSON serializable');
  return encoded;
}

export function decodeEvmParams(encoded: string | undefined): readonly unknown[] | object {
  if (encoded === undefined) return [];
  const value: unknown = JSON.parse(encoded);
  if (!value || typeof value !== 'object') throw new Error('EVM request params are invalid');
  return value as readonly unknown[] | object;
}

export function encodeEvmResult(result: unknown): string {
  const encoded = JSON.stringify(result);
  if (encoded === undefined) throw new Error('EVM result is not JSON serializable');
  return encoded;
}

export function decodeEvmResult<T>(encoded: string): T {
  return JSON.parse(encoded) as T;
}

export function assertEvmChainId(value: unknown): string {
  if (typeof value !== 'string' || !EVM_CHAIN_ID.test(value)) throw new Error('EVM chain ID is invalid');
  return value;
}

export function assertEvmAccounts(value: unknown): EvmAccounts {
  if (!Array.isArray(value) || value.length > 64 ||
      value.some((account) => typeof account !== 'string' || !EVM_ADDRESS.test(account))) {
    throw new Error('EVM accounts result is invalid');
  }
  return value as EvmAccounts;
}
