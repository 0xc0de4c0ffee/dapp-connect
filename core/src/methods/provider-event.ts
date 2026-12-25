import type { ChainId } from '../wire/types.ts';
import { normalizeChainId } from '../wire/validation.ts';

/** EIP-1193 provider events: `dapp` only; never `whisper`. */
export type ProviderEvent =
  | { name: 'connect'; value: { chainId: `0x${string}` } }
  | { name: 'disconnect'; value: { code: number; message: string; data?: unknown } }
  | { name: 'chainChanged'; value: `0x${string}` }
  | { name: 'accountsChanged'; value: `0x${string}`[] }
  | { name: 'message'; value: { type: string; data: unknown } };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function providerChainId(value: unknown): `0x${string}` {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('event is invalid');
  }
  return normalizeChainId(value as ChainId);
}

/**
 * EIP-1193 `disconnect` follows CloseEvent status codes: 1000–1015 or
 * 3000–4999. Arbitrary integers and the 2000–2999 range are not valid.
 */
function isCloseEventCode(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) &&
    ((value >= 1000 && value <= 1015) || (value >= 3000 && value <= 4999));
}

export function providerEvent(value: unknown): ProviderEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('event is invalid');
  }
  const input = value as { name?: unknown; value?: unknown };
  if (Object.keys(input).some((key) => key !== 'name' && key !== 'value')) {
    throw new Error('event is invalid');
  }
  switch (input.name) {
    case 'connect': {
      const event = input.value;
      if (!event || typeof event !== 'object' || Array.isArray(event) ||
          Object.keys(event).some((key) => key !== 'chainId')) {
        throw new Error('event is invalid');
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
        throw new Error('event is invalid');
      }
      return { name: 'accountsChanged', value: [...input.value] as `0x${string}`[] };
    }
    case 'disconnect': {
      const error = input.value as { code?: unknown; message?: unknown; data?: unknown };
      if (!error || typeof error !== 'object' || Array.isArray(error) ||
          Object.keys(error).some((key) => key !== 'code' && key !== 'message' && key !== 'data') ||
          !isCloseEventCode(error.code) || typeof error.message !== 'string' || !error.message) {
        throw new Error('event is invalid');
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
          typeof message.type !== 'string' || !message.type ||
          !('data' in message) || message.data === undefined) {
        throw new Error('event is invalid');
      }
      return { name: 'message', value: { type: message.type, data: message.data } };
    }
    default:
      throw new Error('event is invalid');
  }
}
