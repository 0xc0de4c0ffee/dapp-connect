export class ProtocolError extends Error {}
export class ReconnectSuperseded extends Error {}

/** Internal control flow: drop a request without a wire reply or state change. */
export class DropRequest extends Error {}

/** A claimed-secret connect that cannot complete burns the invite back to idle. */
export class BurnedInvite extends DropRequest {}

/** Closed control params: a record whose members are all in `allowed`. */
export function closedParams(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolError('request params are invalid');
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw new ProtocolError('request params are invalid');
  }
  return record;
}

/** Control params that must be `{}` or absent. */
export function emptyParams(value: unknown): void {
  if (value !== undefined) closedParams(value, []);
}

export function toError(error: unknown): { code: number; message: string; data?: unknown } {
  const candidate = error as { code?: unknown; message?: unknown; data?: unknown };
  return {
    code: Number.isInteger(candidate?.code) ? candidate.code as number : -32603,
    message: typeof candidate?.message === 'string' && candidate.message
      ? candidate.message : 'request failed',
    ...(candidate?.data === undefined ? {} : { data: candidate.data }),
  };
}

/** Positive safe-integer timeout in milliseconds. */
export function timeoutOption(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} is invalid`);
  return value;
}
