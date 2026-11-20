import type { DebugHandler } from 'dapp-connect/shared';
import type { ConnectionRpcOptions, Nip46Handler } from './rpc.ts';
import { Nip46Error } from './errors.ts';

export interface Nip46TimingOptions {
  maxJsonBytes?: number;
  maxParamBytes?: number;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  debug?: DebugHandler;
}

export function pairingTimeout(value: number | undefined): number {
  if (value === undefined) return 30_000;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Nip46Error('NIP-46 pairing timeout is invalid', 'invalid_input');
  }
  return value;
}

export function rpcOptions(options: Nip46TimingOptions): ConnectionRpcOptions {
  return {
    ...(options.maxJsonBytes !== undefined ? { maxJsonBytes: options.maxJsonBytes } : {}),
    ...(options.maxParamBytes !== undefined ? { maxParamBytes: options.maxParamBytes } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.authTimeoutMs !== undefined ? { authTimeoutMs: options.authTimeoutMs } : {}),
    ...(options.debug !== undefined ? { debug: options.debug } : {}),
  };
}
