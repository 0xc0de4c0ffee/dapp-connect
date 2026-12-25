import { expect, test } from 'bun:test';
import { DAG_CBOR_CODEC, DAG_PB_CODEC, cidBase32, createCid } from '@dapp-connect/sdk/ipld';
import { ManifestBlockLoader, type ManifestRoot } from '@dapp-connect/sdk/manifest';

const abiBytes = new TextEncoder().encode('{"abi":[]}');
const iconBytes = new Uint8Array([1, 2, 3, 4]);
const abiCid = cidBase32(createCid(abiBytes));
const iconCid = cidBase32(createCid(iconBytes));

function root(): ManifestRoot {
  return {
    version: 1,
    name: 'Example',
    updatedAt: 0,
    blocks: {
      [abiCid]: { size: abiBytes.length, mediaType: 'application/json' },
      [iconCid]: { size: iconBytes.length, mediaType: 'image/png' },
    },
  };
}

test('manifest block loader verifies CIDs and caches bounded content', async () => {
  let calls = 0;
  const loader = new ManifestBlockLoader(root(), {
    cidResolver: async (cid) => {
      calls++;
      return cid === abiCid ? abiBytes : iconBytes;
    },
    maxTotalBytes: 1_024,
  });
  const abi = await loader.load(abiCid);
  const icon = await loader.load(iconCid);
  expect(new TextDecoder().decode(abi.bytes)).toBe('{"abi":[]}');
  expect([...icon.bytes]).toEqual([1, 2, 3, 4]);
  expect(loader.totalBytes).toBe(abiBytes.length + iconBytes.length);
  await loader.load(abiCid);
  expect(calls).toBe(2);
});

test('manifest block loader enforces role-specific descriptor limits', async () => {
  const contract = (clearSigning: string) => ({
    chainId: 1,
    address: '0x1111111111111111111111111111111111111111' as const,
    abi: { '/': abiCid },
    clearSigning: { '/': clearSigning },
  });
  const descriptorRoot = (bytes: Uint8Array): { root: ManifestRoot; cid: string } => {
    const cid = cidBase32(createCid(bytes));
    return {
      cid,
      root: {
        version: 1,
        name: 'Example',
        updatedAt: 0,
        contracts: [contract(cid)],
        blocks: {
          [abiCid]: { size: abiBytes.length, mediaType: 'application/json' },
          [cid]: { size: bytes.length, mediaType: 'application/json' },
        },
      },
    };
  };

  const oversized = descriptorRoot(new Uint8Array(300_000));
  await expect(new ManifestBlockLoader(oversized.root, {
    cidResolver: async () => new Uint8Array(300_000),
  }).load(oversized.cid)).rejects.toThrow('too large');

  const accepted = descriptorRoot(new Uint8Array(200_000));
  const loader = new ManifestBlockLoader(accepted.root, {
    cidResolver: async () => new Uint8Array(200_000),
  });
  expect((await loader.load(accepted.cid)).bytes).toHaveLength(200_000);
});

test('manifest block loader rejects undeclared, mismatched, oversized, and excess blocks', async () => {
  expect(() => new ManifestBlockLoader(root(), {
    cidResolver: async () => abiBytes,
    timeoutMs: 0,
  })).toThrow('timeout');

  await expect(new ManifestBlockLoader(root(), {
    cidResolver: async () => abiBytes,
  }).load(cidBase32(createCid(new Uint8Array([9]))))).rejects.toThrow('not declared');

  await expect(new ManifestBlockLoader(root(), {
    cidResolver: async () => ({ bytes: abiBytes, mediaType: 'image/png' }),
  }).load(abiCid)).rejects.toThrow('media type');

  await expect(new ManifestBlockLoader(root(), {
    cidResolver: async () => new Uint8Array(300_000),
  }).load(iconCid)).rejects.toThrow('too large');

  const total = new ManifestBlockLoader(root(), {
    cidResolver: async (cid) => cid === abiCid ? abiBytes : iconBytes,
    maxTotalBytes: abiBytes.length,
  });
  await total.load(abiCid);
  await expect(total.load(iconCid)).rejects.toThrow('total');
  expect(total.totalBytes).toBe(abiBytes.length);
});

test('manifest block loader rejects a declared size that mismatches the bytes', async () => {
  const wrong = root();
  wrong.blocks![abiCid]!.size = abiBytes.length + 1;
  await expect(new ManifestBlockLoader(wrong, {
    cidResolver: async () => abiBytes,
  }).load(abiCid)).rejects.toThrow('size');
});

test('manifest block loader shares in-flight fetches and counts them once', async () => {
  let calls = 0;
  let release!: () => void;
  const loader = new ManifestBlockLoader(root(), {
    cidResolver: async () => {
      calls++;
      await new Promise<void>((resolve) => { release = resolve; });
      return abiBytes;
    },
  });
  const first = loader.load(abiCid);
  const second = loader.load(abiCid);
  release();
  const [one, two] = await Promise.all([first, second]);
  expect(one).toBe(two);
  expect(calls).toBe(1);
  expect(loader.totalBytes).toBe(abiBytes.length);

  // A failed load is not cached; the next attempt fetches again.
  calls = 0;
  const failing = new ManifestBlockLoader(root(), {
    cidResolver: async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
      return abiBytes;
    },
  });
  await expect(failing.load(abiCid)).rejects.toThrow('offline');
  expect((await failing.load(abiCid)).bytes).toBe(abiBytes);
  expect(calls).toBe(2);
  expect(failing.totalBytes).toBe(abiBytes.length);
});

test('failed block validation consumes the retrieved-byte budget', async () => {
  const loader = new ManifestBlockLoader(root(), {
    cidResolver: async () => iconBytes,
    maxTotalBytes: iconBytes.length,
  });
  await expect(loader.load(abiCid)).rejects.toThrow('CID');
  expect(loader.totalBytes).toBe(iconBytes.length);
  await expect(loader.load(iconCid)).rejects.toThrow('total');
});
test('manifest block loader cannot raise the total byte ceiling', async () => {
  const chunk = 1024 * 1024;
  const entries: Array<[string, Uint8Array]> = [];
  for (let index = 0; index < 9; index++) {
    const bytes = new Uint8Array(chunk).fill(index);
    entries.push([cidBase32(createCid(bytes)), bytes]);
  }
  const blocks: Record<string, { size: number; mediaType: string }> = {};
  const byCid = new Map(entries);
  for (const [cid, bytes] of entries) {
    blocks[cid] = { size: bytes.length, mediaType: 'application/octet-stream' };
  }
  const loader = new ManifestBlockLoader({
    version: 1, name: 'Example', updatedAt: 0, blocks,
  }, {
    cidResolver: async (cid) => byCid.get(cid)!,
    // A caller override above the draft ceiling is clamped, not honored.
    maxTotalBytes: 64 * 1024 * 1024,
  });
  for (const [cid] of entries.slice(0, 8)) await loader.load(cid);
  expect(loader.totalBytes).toBe(8 * 1024 * 1024);
  await expect(loader.load(entries[8]![0])).rejects.toThrow('total');
});

test('manifest block loader rejects dag-pb and codec-mismatched leaves', async () => {
  let calls = 0;
  const cidResolver = async () => {
    calls++;
    return iconBytes;
  };

  // DAG-PB/UnixFS files are outside draft v1; no traversal or gateway decode.
  const pbCid = cidBase32(createCid(iconBytes, DAG_PB_CODEC));
  const pbRoot: ManifestRoot = {
    ...root(),
    blocks: { [pbCid]: { size: iconBytes.length, mediaType: 'image/png' } },
  };
  await expect(new ManifestBlockLoader(pbRoot, { cidResolver })
    .load(pbCid)).rejects.toThrow('unsupported');
  expect(calls).toBe(0);

  const cborCid = cidBase32(createCid(iconBytes, DAG_CBOR_CODEC));
  const cborRoot: ManifestRoot = {
    ...root(),
    blocks: { [cborCid]: { size: iconBytes.length, mediaType: 'image/png' } },
  };
  await expect(new ManifestBlockLoader(cborRoot, { cidResolver })
    .load(cborCid)).rejects.toThrow('do not match');
  expect(calls).toBe(0);
});
