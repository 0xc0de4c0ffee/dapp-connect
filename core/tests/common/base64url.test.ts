import { expect, test } from 'bun:test';
import { decodeBase64Url, encodeBase64Url } from '../../src/wire/base64url.ts';

test('base64url encodes and decodes canonical unpadded bytes', () => {
  for (const bytes of [
    Uint8Array.from([0]),
    Uint8Array.from([0xff]),
    Uint8Array.from([1, 2, 3, 4, 5]),
    new Uint8Array(40_000).fill(0xab),
  ]) {
    const encoded = encodeBase64Url(bytes);
    expect(encoded).not.toMatch(/[+/=]/);
    expect([...decodeBase64Url(encoded)]).toEqual([...bytes]);
  }
});

test('base64url rejects empty, non-canonical, padded, or malformed values', () => {
  for (const value of ['', 'abc=', 'a+b', 'a/b', 'a b', 'é', 'AA==']) {
    expect(() => decodeBase64Url(value)).toThrow('base64url');
  }
  // Non-zero unused trailing bits are not canonical base64url.
  expect(() => decodeBase64Url('AB')).toThrow('base64url');
  expect(() => decodeBase64Url(null as never)).toThrow('base64url');
});
