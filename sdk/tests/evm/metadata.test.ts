import { expect, test } from 'bun:test';
import { readContractMetadata } from '@dapp-connect/sdk/evm';
import { DAG_PB_CODEC, parseCid } from '@dapp-connect/sdk/ipld';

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

test('decodes a fixed solc CBOR trailer as a dag-pb CIDv0 multihash reference', () => {
  // Illustrative structure, not a compiled contract or retrievable IPFS file.
  const trailer = [
    0xa2, 0x64, ...enc.encode('ipfs'), 0x58, 0x22, 0x12, 0x20,
    ...new Uint8Array(32),
    0x64, ...enc.encode('solc'), 0x43, 0x00, 0x08, 0x1e,
  ];
  expect(trailer).toHaveLength(51);
  const metadata = readContractMetadata(withSuffix([0x60, 0x00], trailer));
  expect(metadata?.solc).toBe('0.8.30');
  const cid = parseCid(metadata!.cid!);
  expect(cid.codec).toBe(DAG_PB_CODEC);
  expect([...cid.digest]).toEqual([...new Uint8Array(32)]);
});

test('decodes a solc 0.8.35 deployed-bytecode trailer', () => {
  // solc --standard-json, Fixture.sol:
  // pragma solidity ^0.8.0; contract Fixture {
  //   function answer() external pure returns (uint) { return 42; }
  // }
  const trailer = 'a26469706673582212204fc7efd6702e9af3a2ad832a1475ae8741c3500b4aa323303747ce7bc52c2df764736f6c63430008230033';
  const metadata = readContractMetadata(Uint8Array.fromHex(`6000${trailer}`));
  expect(metadata).toEqual({
    solc: '0.8.35',
    cid: 'bafybeicpy7x5m4botlz2flmdfikhlluhihbvac2kumrtan2hzz54klbn64',
  });
});

test('rejects CBOR trailer bytes after the map and duplicate keys', () => {
  const map = cborMap([['solc', cborBytes([0, 8, 30])]]);
  expect(readContractMetadata(withSuffix([0x60], [...map, 0x00]))).toBeUndefined();
  expect(readContractMetadata(withSuffix([0x60], cborMap([
    ['solc', cborBytes([0, 8, 30])],
    ['solc', cborBytes([0, 8, 31])],
  ])))).toBeUndefined();
});
