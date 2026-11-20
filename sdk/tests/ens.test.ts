import { expect, test } from 'bun:test';
import { createPublicClient, custom, decodeFunctionData, encodeFunctionResult, parseAbi, toHex, type PublicClient } from 'viem';
import { mainnet } from 'viem/chains';
import { namehash, normalize, packetToBytes, toCoinType } from 'viem/ens';
import { EnsResolver, EnsResolverCache, ensCoinType, normalizeEnsName } from '@dapp-connect/sdk/ens';
import { discoverManifest, manifestRootCid, type ManifestRoot } from '@dapp-connect/sdk/manifest';

const resolverAddress = '0x1234567890123456789012345678901234567890' as const;
const account = '0x2222222222222222222222222222222222222222' as const;
const universalResolver = '0xeeeeeeee14d718c2b47d9923deab1335e144eeee';

const resolveAbi = parseAbi([
  'function resolveWithGateways(bytes name, bytes data, string[] gateways) returns (bytes result, address resolver)',
]);
const reverseAbi = parseAbi([
  'function reverseWithGateways(bytes reverseName, uint256 coinType, string[] gateways) returns (string resolvedName, address resolver, address reverseResolver)',
]);
const addressAbi = parseAbi(['function addr(bytes32 node, uint256 coinType) returns (bytes)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) returns (string)']);

function clientForCalls(
  handler: (to: `0x${string}`, data: `0x${string}`) => `0x${string}`,
): PublicClient {
  return createPublicClient({
    chain: mainnet,
    transport: custom({
      async request({ method, params }) {
        if (method !== 'eth_call') throw new Error(`unexpected RPC method ${method}`);
        const call = (params as readonly [{ to: `0x${string}`; data: `0x${string}` }, string])[0];
        return handler(call.to, call.data);
      },
    }),
  });
}

function resolveResult(inner: `0x${string}`, resolver = resolverAddress): `0x${string}` {
  return encodeFunctionResult({
    abi: resolveAbi,
    functionName: 'resolveWithGateways',
    result: [inner, resolver],
  });
}

test('ENS normalization and coin types come from viem', () => {
  expect(normalizeEnsName('Alice.WEI.')).toBe('alice.wei');
  expect(normalizeEnsName('ＦＯＯ.eth')).toBe('foo.eth');
  expect(normalizeEnsName('①.eth')).toBe('1.eth');
  expect(ensCoinType(1)).toBe(toCoinType(1));
  expect(ensCoinType(137)).toBe(toCoinType(137));
  for (const name of ['', '.wei', 'alice..wei', 'Alice Wei', 'foo。eth']) {
    expect(() => normalizeEnsName(name)).toThrow('ENS name');
  }
  expect(() => ensCoinType(0)).toThrow('chain ID');
});

test('address lookup delegates to viem Universal Resolver and ENSIP-11', async () => {
  const resolver = new EnsResolver({
    client: clientForCalls((to, data) => {
      expect(to.toLowerCase()).toBe(universalResolver);
      const outer = decodeFunctionData({ abi: resolveAbi, data });
      const [dnsName, inner, gateways] = outer.args;
      expect(dnsName).toBe(toHex(packetToBytes(normalize('alice.wei'))));
      expect(gateways).toEqual(['x-batch-gateway:true']);
      const call = decodeFunctionData({ abi: addressAbi, data: inner });
      expect(call.args).toEqual([namehash('alice.wei'), toCoinType(1)]);
      return resolveResult(encodeFunctionResult({
        abi: addressAbi, functionName: 'addr', result: account,
      }));
    }),
  });
  expect(await resolver.address('Alice.WEI')).toBe(account);
});

test('custom ENSIP-21 gateways are forwarded to viem', async () => {
  const gateway = 'https://gateway.example/{sender}/{data}.json';
  const resolver = new EnsResolver({
    client: clientForCalls((_to, data) => {
      const outer = decodeFunctionData({ abi: resolveAbi, data });
      expect(outer.args[2]).toEqual([gateway]);
      return resolveResult('0x');
    }),
    gatewayUrls: [gateway],
  });
  expect(await resolver.address('alice.wei')).toBeNull();
  expect(() => new EnsResolver({
    client: clientForCalls(() => '0x'), gatewayUrls: [],
  })).toThrow('gateway');
});

test('text lookup and manifest discovery share the viem resolver', async () => {
  const root: ManifestRoot = { version: 1, name: 'Gwei app', updatedAt: 0 };
  const cid = manifestRootCid(root);
  const resolver = new EnsResolver({
    client: clientForCalls((_to, data) => {
      const outer = decodeFunctionData({ abi: resolveAbi, data });
      const [, inner] = outer.args;
      const call = decodeFunctionData({ abi: textAbi, data: inner });
      expect(call.args).toEqual([namehash('alice.gwei'), 'ercx:manifest']);
      return resolveResult(encodeFunctionResult({
        abi: textAbi, functionName: 'text', result: cid,
      }));
    }),
  });
  const location = await discoverManifest({
    authority: 'ALICE.GWEI',
    ens: { textRecord: (name, key) => resolver.text(name, key) },
  });
  expect(location).toEqual({
    kind: 'cid',
    cid,
    mechanism: 'ens-text',
    binding: { kind: 'ens', name: 'alice.gwei' },
  });

  const empty = new EnsResolver({
    client: clientForCalls(() => resolveResult(encodeFunctionResult({
      abi: textAbi, functionName: 'text', result: '',
    }))),
  });
  expect(await empty.text('alice.gwei', 'ercx:manifest')).toBeNull();
});

test('missing address records return null', async () => {
  const resolver = new EnsResolver({ client: clientForCalls(() => resolveResult('0x')) });
  expect(await resolver.address('alice.wei')).toBeNull();
});

test('reverse lookup delegates ENSIP-19 to viem', async () => {
  const resolver = new EnsResolver({
    client: clientForCalls((to, data) => {
      expect(to.toLowerCase()).toBe(universalResolver);
      const call = decodeFunctionData({ abi: reverseAbi, data });
      expect(call.args[1]).toBe(toCoinType(137));
      return encodeFunctionResult({
        abi: reverseAbi,
        functionName: 'reverseWithGateways',
        result: ['wallet.gwei', resolverAddress, resolverAddress],
      });
    }),
  });
  expect(await resolver.reverse(account, 137)).toBe('wallet.gwei');
});

test('ENS resolver requires a viem public client', () => {
  expect(() => new EnsResolver({} as never)).toThrow('viem client');
  expect(() => new EnsResolver({ client: {} as never })).toThrow('viem client');
  expect(() => new EnsResolver({ client: clientForCalls(() => '0x'), cache: {} as never }))
    .toThrow('cache');
  expect(() => new EnsResolverCache({ ttlMs: 0 })).toThrow('TTL');
  expect(() => new EnsResolverCache({ maxEntries: 0 })).toThrow('size');
});

test('shared ENS cache coalesces and reuses text reads', async () => {
  let calls = 0;
  const cache = new EnsResolverCache();
  const client = clientForCalls((_to, data) => {
    calls++;
    const outer = decodeFunctionData({ abi: resolveAbi, data });
    const [, inner] = outer.args;
    const call = decodeFunctionData({ abi: textAbi, data: inner });
    return resolveResult(encodeFunctionResult({
      abi: textAbi, functionName: 'text', result: `value-${call.args[1]}`,
    }));
  });
  const first = new EnsResolver({ client, cache });
  const second = new EnsResolver({ client, cache });

  expect(await first.text('Alice.GWEI', 'ercx:manifest')).toBe('value-ercx:manifest');
  expect(await second.text('alice.gwei', 'ercx:manifest')).toBe('value-ercx:manifest');
  expect(calls).toBe(1);

  // Concurrent loads share one in-flight request.
  const [left, right] = await Promise.all([
    first.text('alice.gwei', 'other'),
    second.text('ALICE.GWEI', 'other'),
  ]);
  expect([left, right]).toEqual(['value-other', 'value-other']);
  expect(calls).toBe(2);
});

test('ENS cache isolates different clients and gateway configurations', async () => {
  const cache = new EnsResolverCache();
  const makeClient = (value: string) => clientForCalls((_to, data) => {
    const outer = decodeFunctionData({ abi: resolveAbi, data });
    const call = decodeFunctionData({ abi: textAbi, data: outer.args[1] });
    return resolveResult(encodeFunctionResult({
      abi: textAbi, functionName: 'text', result: `${value}-${call.args[1]}`,
    }));
  });
  const first = new EnsResolver({ client: makeClient('first'), cache });
  const second = new EnsResolver({ client: makeClient('second'), cache });
  expect(await first.text('alice.gwei', 'key')).toBe('first-key');
  expect(await second.text('alice.gwei', 'key')).toBe('second-key');

  const gateway = 'https://gateway.example/{sender}/{data}.json';
  let gatewayCalls = 0;
  const gatewayClient = clientForCalls((_to, data) => {
    gatewayCalls++;
    const outer = decodeFunctionData({ abi: resolveAbi, data });
    const call = decodeFunctionData({ abi: textAbi, data: outer.args[1] });
    return resolveResult(encodeFunctionResult({
      abi: textAbi, functionName: 'text', result: `gateway-${call.args[1]}`,
    }));
  });
  const one = new EnsResolver({ client: gatewayClient, cache });
  const custom = new EnsResolver({ client: gatewayClient, cache, gatewayUrls: [gateway] });
  expect(await one.text('alice.gwei', 'key')).toBe('gateway-key');
  expect(await custom.text('alice.gwei', 'key')).toBe('gateway-key');
  expect(gatewayCalls).toBe(2);
});

test('ENS cache clear prevents in-flight loads from repopulating', async () => {
  const cache = new EnsResolverCache();
  let release!: (value: string) => void;
  const pending = cache.getOrLoad('key', () => new Promise<string>((resolve) => {
    release = resolve;
  }));
  cache.clear();
  release('stale');
  expect(await pending).toBe('stale');
  expect(cache.get('key')).toBeUndefined();
  expect(await cache.getOrLoad('key', async () => 'fresh')).toBe('fresh');
  expect(cache.get('key')).toBe('fresh');
});

test('ENS cache expires entries and evicts the least-recently-used value', async () => {
  let now = 1_000;
  const cache = new EnsResolverCache({ ttlMs: 100, maxEntries: 2, now: () => now });
  cache.set('a', '1');
  cache.set('b', '2');
  expect(cache.get('a')).toBe('1');
  cache.set('c', '3');
  expect(cache.get('a')).toBe('1');
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('c')).toBe('3');
  now += 101;
  expect(cache.get('b')).toBeUndefined();
  cache.set('d', null);
  expect(cache.get('d')).toBeNull();
});
