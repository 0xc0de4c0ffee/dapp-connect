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
