import { parseEvmRequest, type EvmRequestArguments } from 'dapp-connect/shared';
import { parseEvmCaip2 } from './caip.ts';
import { WC_METHOD } from './constants.ts';

export interface WcSessionRequestParams {
  chainId: string;
  request: EvmRequestArguments & { expiry?: number };
}
export interface WcJsonRpcRequest<T> { jsonrpc: '2.0'; id: number; method: string; params: T }
export interface WcJsonRpcSuccess<T> { jsonrpc: '2.0'; id: number; result: T }
export interface WcJsonRpcFailure {
  jsonrpc: '2.0';
  id: number;
  error: { code: number; message: string; data?: unknown };
}
export type WcJsonRpcResponse<T> = WcJsonRpcSuccess<T> | WcJsonRpcFailure;

export function wcRequest<T>(id: number, method: string, params: T): WcJsonRpcRequest<T> {
  if (!Number.isSafeInteger(id) || id < 0 || !WC_METHOD.test(method)) {
    throw new Error('WalletConnect RPC request is invalid');
  }
  return { jsonrpc: '2.0', id, method, params };
}

export function rpcId(value: unknown): number {
  if (value && typeof value === 'object') {
    const id = (value as Record<string, unknown>).id;
    if (Number.isSafeInteger(id) && (id as number) >= 0) return id as number;
  }
  return 0;
}

export function parseSessionRequest(value: unknown): WcJsonRpcRequest<WcSessionRequestParams> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('WalletConnect request is invalid');
  const message = value as Record<string, unknown>;
  if (message.jsonrpc !== '2.0' || !Number.isSafeInteger(message.id) || (message.id as number) < 0 ||
      message.method !== 'wc_sessionRequest' || !message.params || typeof message.params !== 'object' ||
      Array.isArray(message.params)) throw new Error('WalletConnect request is invalid');
  const params = message.params as Record<string, unknown>;
  if (typeof params.chainId !== 'string') throw new Error('WalletConnect chain is not EVM');
  parseEvmCaip2(params.chainId);
  const rawRequest = params.request;
  if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
    throw new Error('WalletConnect request is invalid');
  }
  const expiry = (rawRequest as Record<string, unknown>).expiry;
  if (expiry !== undefined && !Number.isSafeInteger(expiry)) {
    throw new Error('WalletConnect request expiry is invalid');
  }
  const request = parseEvmRequest(rawRequest);
  return {
    jsonrpc: '2.0', id: message.id as number, method: 'wc_sessionRequest',
    params: {
      chainId: params.chainId,
      request: { ...request, ...(expiry === undefined ? {} : { expiry: expiry as number }) },
    },
  };
}

export function forwardError(error: unknown): WcJsonRpcFailure['error'] {
  if (error && typeof error === 'object') {
    const value = error as Record<string, unknown>;
    if (typeof value.code === 'number' && Number.isSafeInteger(value.code)) {
      const message = typeof value.message === 'string' && value.message
        ? value.message
        : 'WalletConnect request failed';
      return {
        code: value.code,
        message,
        ...(value.data !== undefined ? { data: value.data } : {}),
      };
    }
  }
  return { code: -32603, message: error instanceof Error ? error.message : 'WalletConnect request failed' };
}
