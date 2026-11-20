import { expect, test } from 'bun:test';
import { fetchAbi, fetchDescriptor, fetchManifest } from '@dapp-connect/sdk/evm';
import type { EvmAccessManifest } from '@dapp-connect/sdk/evm';
import { createCid } from '@dapp-connect/sdk/ipld';

const encode = new TextEncoder();
const exchange = (bytes: Uint8Array) => ({ requestBlock: async () => bytes });
const block = (value: unknown) => {
  const bytes = encode.encode(JSON.stringify(value));
  return { bytes, cid: createCid(bytes).text };
};

const manifest: EvmAccessManifest = {
  v: 1,
  chainId: '0x1',
  contracts: [{
    address: '0xab16a96d359ec26a11e2c2b3d8f8b8942d5bfcdb',
    functions: [{ signature: 'balanceOf(address)', kind: 'read', selector: '0x70a08231' }],
  }],
};

test('fetches and validates manifest, ABI, and descriptor JSON', async () => {
  const abi = [{ type: 'function', name: 'balanceOf' }, { type: 'event', name: 'Transfer' }];
  const descriptor = { name: 'Token', standards: ['erc20'] };
  for (const [value, fetch] of [[manifest, fetchManifest], [abi, fetchAbi], [descriptor, fetchDescriptor]] as const) {
    const { bytes, cid } = block(value);
    expect(await fetch(exchange(bytes), cid)).toEqual(value);
  }
});

test('rejects tampered and missing blocks', async () => {
  const { cid } = block(manifest);
  await expect(fetchManifest(exchange(encode.encode('{}')), cid)).rejects.toThrow('hash mismatch');
  const missing = { requestBlock: async () => { throw new Error('ipld_block_missing'); } };
  await expect(fetchManifest(missing, cid)).rejects.toThrow('missing');
});

test('rejects non-canonical manifest bytes even when their CID matches', async () => {
  const bytes = encode.encode(`${JSON.stringify(manifest)}\n`);
  await expect(fetchManifest(exchange(bytes), createCid(bytes).text)).rejects.toThrow('not canonical');
});

test('rejects oversize, malformed, and non-UTF-8 JSON', async () => {
  const oversized = new Uint8Array(256 * 1024 + 1);
  await expect(fetchManifest(exchange(oversized), createCid(oversized).text)).rejects.toThrow('too large');
  for (const bytes of [encode.encode('{'), Uint8Array.from([0xff])]) {
    await expect(fetchDescriptor(exchange(bytes), createCid(bytes).text)).rejects.toThrow();
  }
});

test('rejects invalid manifest, ABI, and descriptor shapes', async () => {
  for (const [value, fetch] of [
    [{ ...manifest, chainId: '1' }, fetchManifest],
    [[{ type: 'invalid' }], fetchAbi],
    [[], fetchDescriptor],
  ] as const) {
    const { bytes, cid } = block(value);
    await expect(fetch(exchange(bytes), cid)).rejects.toThrow();
  }
});
