import { expect, test } from 'bun:test';
import { readContractMetadata } from '@dapp-connect/sdk/evm';

const enc = new TextEncoder();

function head(major: number, value: number): number[] {
  if (value < 24) return [(major << 5) | value];
  if (value < 256) return [(major << 5) | 24, value];
  return [(major << 5) | 25, value >> 8, value & 0xff];
}

function cborBytes(value: number[]): number[] {
  return [...head(2, value.length), ...value];
}

function cborText(value: string): number[] {
  const bytes = [...enc.encode(value)];
  return [...head(3, bytes.length), ...bytes];
}

function cborMap(entries: Array<[string, number[]]>): number[] {
  return [head(5, entries.length)[0]!, ...entries.flatMap(([key, value]) => [...cborText(key), ...value])];
}

function withSuffix(code: number[], cbor: number[]): Uint8Array {
  return Uint8Array.from([...code, ...cbor, cbor.length >> 8, cbor.length & 0xff]);
}

test('reads the Solidity CBOR metadata suffix', () => {
  const digest = Array.from({ length: 32 }, (_, index) => index);
  const cbor = cborMap([
    ['ipfs', cborBytes([0x12, 0x20, ...digest])],
    ['solc', cborBytes([0, 8, 30])],
    ['experimental', [0xf5]],
  ]);
  const metadata = readContractMetadata(withSuffix([0x60, 0x80, 0x60], cbor));
  expect(metadata?.solc).toBe('0.8.30');
  expect(metadata?.experimental).toBe(true);
  expect(metadata?.cid).toMatch(/^b[a-z2-7]+$/);
  expect(metadata?.cid?.length).toBeGreaterThan(50);

  expect(readContractMetadata(withSuffix([0x60], cborMap([
    ['bzzr1', cborBytes([0xde, 0xad, 0xbe, 0xef])],
  ])))?.swarm).toBe('deadbeef');

  // A malformed swarm field must not surface as an empty metadata object.
  expect(readContractMetadata(withSuffix([0x60], cborMap([['bzzr1', [0x01]]])))).toBeUndefined();
  expect(readContractMetadata(Uint8Array.from([0x60, 0x80]))).toBeUndefined();
  expect(readContractMetadata(withSuffix([0x60], cborMap([['solc', cborText('0.8.30')]])))?.solc)
    .toBe('0.8.30');
  const truncated = withSuffix([0x60], cbor);
  truncated[truncated.length - 2] = 0xff;
  expect(readContractMetadata(truncated)).toBeUndefined();
  expect(readContractMetadata(withSuffix([0x60], [0x9f, 0xff]))).toBeUndefined();
});
