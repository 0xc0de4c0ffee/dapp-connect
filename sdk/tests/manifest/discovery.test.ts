import { expect, test } from 'bun:test';
import { discoverManifest, manifestRootCid, type ManifestRoot } from '@dapp-connect/sdk/manifest';

const root: ManifestRoot = { version: 1, name: 'Example', updatedAt: 0 };
const rootCid = manifestRootCid(root);

test('explicit CID wins over connector well-known discovery', async () => {
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: rootCid,
    ens: {
      textRecord: async () => {
        throw new Error('must not resolve ENS after an explicit manifest');
      },
    },
  });
  expect(location).toEqual({
    kind: 'cid',
    cid: rootCid,
    mechanism: 'explicit-cid',
    binding: { kind: 'none' },
  });
});

test('explicit relative path is already decoded and stays same-origin', async () => {
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: './.well-known/a b/manifest.json',
  });
  expect(location).toEqual({
    kind: 'http',
    url: 'https://app.example/.well-known/a%20b/manifest.json',
    mechanism: 'explicit-path',
    binding: { kind: 'origin', origin: 'https://app.example' },
  });
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: './a/../b',
  })).rejects.toThrow('manifest');
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: 'https://evil.example/manifest.json',
  })).rejects.toThrow('manifest');
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: '/manifest.json',
  })).rejects.toThrow('manifest');
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: '//evil.example/manifest.json',
  })).rejects.toThrow('manifest');
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: './manifest.json?x=1',
  })).rejects.toThrow('invalid');
});

test('explicit failure never falls back to well-known', async () => {
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: 'bafy-not-a-cid',
  })).rejects.toThrow('manifest');
  // Only canonical base32 dag-cbor CIDs resolve; other codecs reject.
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
  })).rejects.toThrow('manifest');
  await expect(discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: 'not-a-reference',
  })).rejects.toThrow('manifest');
});

test('well-known precedes parent, text record, and contenthash', async () => {
  let textCalls = 0;
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    authority: 'alice.eth',
    ens: {
      parent: 'example.eth',
      subpath: ['alice'],
      textRecord: async () => {
        textCalls++;
        return rootCid;
      },
      contenthash: async () => `ipfs://${rootCid}`,
    },
  });
  expect(textCalls).toBe(0);
  expect(location).toEqual({
    kind: 'http',
    url: 'https://app.example/.well-known/ercx-manifest',
    mechanism: 'well-known',
    binding: { kind: 'origin', origin: 'https://app.example' },
  });
});

test('parent-hosted ENS path uses encoded subpath labels', async () => {
  const location = await discoverManifest({
    authority: 'alice.eth',
    ens: { parent: 'example.eth', subpath: ['alice', 'team one'] },
  });
  expect(location).toEqual({
    kind: 'http',
    url: 'https://example.eth/.well-known/eth/alice/team%20one/manifest.json',
    mechanism: 'parent',
    binding: { kind: 'parent', parent: 'example.eth', subpath: ['alice', 'team one'] },
  });
});

test('ENS text record and contenthash resolve in order with ENS binding', async () => {
  const text = await discoverManifest({
    authority: 'alice.eth',
    ens: { textRecord: async (name, key) => {
      expect(name).toBe('alice.eth');
      expect(key).toBe('ercx:manifest');
      return rootCid;
    } },
  });
  expect(text).toEqual({
    kind: 'cid',
    cid: rootCid,
    mechanism: 'ens-text',
    binding: { kind: 'ens', name: 'alice.eth' },
  });

  let contenthashCalls = 0;
  const content = await discoverManifest({
    authority: 'ALICE.WEI',
    ens: {
      textRecord: async () => null,
      contenthash: async (name) => {
        contenthashCalls++;
        expect(name).toBe('alice.wei');
        return `ipfs://${rootCid}`;
      },
    },
  });
  expect(contenthashCalls).toBe(1);
  expect(content).toEqual({
    kind: 'cid',
    cid: rootCid,
    path: ['.well-known', 'ercx-manifest'],
    mechanism: 'ens-contenthash',
    binding: { kind: 'ens', name: 'alice.wei' },
  });
});

test('resolver failure does not silently fall through', async () => {
  let contenthashCalls = 0;
  await expect(discoverManifest({
    authority: 'alice.eth',
    ens: {
      textRecord: async () => {
        throw new Error('resolver offline');
      },
      contenthash: async () => {
        contenthashCalls++;
        return `ipfs://${rootCid}`;
      },
    },
  })).rejects.toThrow('resolver offline');
  expect(contenthashCalls).toBe(0);
});

test('present but empty ENS text records do not fall through to contenthash', async () => {
  for (const record of ['', '  ']) {
    let contenthashCalls = 0;
    await expect(discoverManifest({
      authority: 'alice.eth',
      ens: {
        textRecord: async () => record,
        contenthash: async () => {
          contenthashCalls++;
          return `ipfs://${rootCid}`;
        },
      },
    })).rejects.toThrow('CID');
    expect(contenthashCalls).toBe(0);
  }
});

test('non-ENS authority without origin only succeeds with an explicit CID', async () => {
  await expect(discoverManifest({ authority: '0x1111111111111111111111111111111111111111' }))
    .rejects.toThrow('no applicable location');
  const explicit = await discoverManifest({
    authority: '0x1111111111111111111111111111111111111111',
    manifest: rootCid,
  });
  expect(explicit.mechanism).toBe('explicit-cid');
});

test('loopback HTTP origins match the ERC-X loopback rule', async () => {
  for (const connectorOrigin of ['http://a.localhost:3000', 'http://127.1.2.3:8080']) {
    const location = await discoverManifest({ connectorOrigin });
    expect(location.kind).toBe('http');
  }
  for (const connectorOrigin of ['http://127.0.0.256', 'http://10.0.0.1']) {
    await expect(discoverManifest({ connectorOrigin })).rejects.toThrow('origin');
  }
});
