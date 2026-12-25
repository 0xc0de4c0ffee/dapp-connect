/** Small pure helpers shared by core protocols. */

import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

const encoder = new TextEncoder();

export const randomId = () => bytesToHex(randomBytes(32));
export const clone = <T>(value: T): T => structuredClone(value);
export const utf8Size = (value: string) => encoder.encode(value).byteLength;

/** Count Unicode code points without materializing an array. */
export function utf8Chars(value: string): number {
  let count = 0;
  for (const _char of value) count++;
  return count;
}

/** Replace Promise.any's generic failure with bounded per-relay causes. */
export function relayPublishError(
  error: unknown,
  redact: (message: string) => string = (message) => message,
): AggregateError {
  const errors = error instanceof AggregateError ? error.errors : [error];
  const reasons = [...new Set(errors.map((item) =>
    redact(item instanceof Error ? item.message : typeof item === 'string' ? item : 'relay publish failed')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, 160),
  ).filter(Boolean))];
  const detail = reasons.length ? `: ${reasons.join('; ')}` : '';
  return new AggregateError(errors, `all relay publishes failed${detail}`);
}
