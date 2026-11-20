import { expect, test } from 'bun:test';
import {
  encodeAccessManifest,
  manifestCid,
  parseAccessManifest,
  selectorOf,
  type EvmAccessManifest,
} from '@dapp-connect/sdk/evm';

const manifest: EvmAccessManifest = {
  v: 1,
  chainId: '0x1',
  contracts: [{
    address: '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb',
    name: 'USD Coin',
    standard: 'erc20',
    functions: [
      { signature: 'balanceOf(address)', kind: 'read' },
      { signature: 'transfer(address,uint256)', kind: 'write' },
      { signature: 'approve(address,uint256)', kind: 'write', role: 'holder' },
    ],
    roles: ['holder'],
  }],
};

test('signatures derive the expected selectors', () => {
  expect(selectorOf('transfer(address,uint256)')).toBe('0xa9059cbb');
  expect(selectorOf('balanceOf(address)')).toBe('0x70a08231');
  expect(() => selectorOf('bad signature')).toThrow('signature');
});

test('manifests validate, normalize and hash deterministically', () => {
  const parsed = parseAccessManifest(manifest);
  expect(parsed.chainId).toBe('0x1');
  expect(parsed.contracts[0]!.functions).toHaveLength(3);
  expect(encodeAccessManifest(parsed)).toBe(encodeAccessManifest(manifest));
  expect(manifestCid(manifest)).toBe(manifestCid(parseAccessManifest(manifest)));
  expect(manifestCid(manifest)).toBe(manifestCid({
    ...manifest,
    contracts: [{
      ...manifest.contracts[0]!,
      address: manifest.contracts[0]!.address.toLowerCase(),
      functions: manifest.contracts[0]!.functions.map((fn) => ({
        ...fn, selector: selectorOf(fn.signature),
      })),
    }],
  }));

  expect(() => parseAccessManifest({ ...manifest, chainId: '1' })).toThrow('chain ID');
  expect(() => parseAccessManifest({
    ...manifest,
    contracts: [{ ...manifest.contracts[0], functions: [{ signature: 'x()', kind: 'read', role: 'r' }] }],
  })).toThrow('role');
  expect(() => parseAccessManifest({
    ...manifest,
    contracts: [{ ...manifest.contracts[0], functions: [{ signature: 'transfer(address,uint256)', kind: 'write', selector: '0xdeadbeef' }] }],
  })).toThrow('selector');
  expect(() => parseAccessManifest({
    ...manifest,
    contracts: [{ ...manifest.contracts[0], functions: [
      { signature: 'transfer(address,uint256)', kind: 'write' },
      { signature: 'transfer(address,uint256)', kind: 'write' },
    ] }],
  })).toThrow('duplicated');
  expect(() => parseAccessManifest({
    ...manifest,
    contracts: [manifest.contracts[0], manifest.contracts[0]],
  })).toThrow('duplicated');
  expect(() => parseAccessManifest({
    ...manifest,
    contracts: [{ ...manifest.contracts[0], functions: [{ signature: 'f((uint256,address))', kind: 'read' }] }],
  })).toThrow('signature');
});

test('rejects malformed manifest fields and bounds', () => {
  const contract = manifest.contracts[0]!;
  expect(() => parseAccessManifest(null)).toThrow('manifest');
  expect(() => parseAccessManifest({ ...manifest, contracts: [] })).toThrow('contracts');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, address: '0x1234' }],
  })).toThrow('address');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, functions: [] }],
  })).toThrow('functions');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, functions: [{ signature: 'x()', kind: 'other' }] }],
  })).toThrow('kind');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, functions: [{ signature: 'x()', kind: 'read', returns: '(' }] }],
  })).toThrow('return');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, proxy: { kind: 'bad' } }],
  })).toThrow('proxy');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, proxy: { kind: 'erc1967', implementation: '0x1234' } }],
  })).toThrow('implementation');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, proxy: [] }],
  })).toThrow('proxy');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, abiCid: 'bad' }],
  })).toThrow('CID');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, abiCid: 1 }],
  })).toThrow('CID');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, standard: 'bad standard' }],
  })).toThrow('standard');
  expect(() => parseAccessManifest({
    ...manifest, contracts: [{ ...contract, roles: ['bad role'] }],
  })).toThrow('roles');
});
