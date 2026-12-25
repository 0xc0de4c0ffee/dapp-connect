import { expect, test } from 'bun:test';
import { discoverManifest, manifestRootCid, type ManifestRoot } from '@dapp-connect/sdk/manifest';

const root: ManifestRoot = { version: 1, name: 'Example', updatedAt: 0 };
const rootCid = manifestRootCid(root);

test('explicit CID is addressed directly', async () => {
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: rootCid,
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

test('missing or invalid explicit reference fails without fallback', async () => {
  for (const manifest of [undefined, 'bafy-not-a-cid', 'not-a-reference',
    'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi']) {
    await expect(discoverManifest({
      connectorOrigin: 'https://app.example',
      ...(manifest === undefined ? {} : { manifest }),
    })).rejects.toThrow(/manifest/i);
  }
});

test('relative paths require a loopback-or-HTTPS connector origin', async () => {
  await expect(discoverManifest({ manifest: './manifest.json' }))
    .rejects.toThrow('connector origin');
  for (const connectorOrigin of ['http://a.localhost:3000', 'http://127.1.2.3:8080']) {
    const location = await discoverManifest({ connectorOrigin, manifest: './manifest.json' });
    expect(location.kind).toBe('http');
  }
  for (const connectorOrigin of ['http://127.0.0.256', 'http://10.0.0.1']) {
    await expect(discoverManifest({ connectorOrigin, manifest: './manifest.json' }))
      .rejects.toThrow('origin');
  }
});
