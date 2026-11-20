import { ERC_X_MAX_METHODS } from './types.ts';
import { isErcXMethodName } from './validation.ts';

export const DEFAULT_TIMEOUT = 30_000;

/** Positive safe-integer timeout in milliseconds. */
export function timeoutOption(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} is invalid`);
  return value;
}

export class ErcXProtocolError extends Error {}
export class ErcXReconnectSuperseded extends Error {}

/** Internal control flow: drop a request without a wire reply or state change. */
export class ErcXDropRequest extends Error {}

/** A claimed-secret connect that cannot complete burns the invite back to idle. */
export class ErcXBurnedInvite extends ErcXDropRequest {}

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

/** Closed control params: a record whose members are all in `allowed`. */
export function closedParams(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ErcXProtocolError('ERC-X request params are invalid');
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw new ErcXProtocolError('ERC-X request params are invalid');
  }
  return record;
}

/** Control params that must be `{}` or absent. */
export function emptyParams(value: unknown): void {
  if (value !== undefined) closedParams(value, []);
}

export function intersect(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  const result = left.filter((relay) => rightSet.has(relay)).sort();
  if (!result.length) throw new Error('ERC-X relay intersection is empty');
  return result;
}

export function sameRelays(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((relay) => right.includes(relay));
}

export function asMethods(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > ERC_X_MAX_METHODS ||
      value.some((item) => !isErcXMethodName(item)) ||
      new Set(value).size !== value.length) {
    throw new Error('ERC-X methods are invalid');
  }
  return [...value].sort();
}

export function toError(error: unknown): { code: number; message: string; data?: unknown } {
  const candidate = error as { code?: unknown; message?: unknown; data?: unknown };
  return {
    code: Number.isInteger(candidate?.code) ? candidate.code as number : -32603,
    message: typeof candidate?.message === 'string' && candidate.message
      ? candidate.message : 'ERC-X request failed',
    ...(candidate?.data === undefined ? {} : { data: candidate.data }),
  };
}
