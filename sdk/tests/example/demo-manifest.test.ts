import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  decodeManifestValue,
  parseManifestEnvelope,
  parseManifestRoot,
} from '@dapp-connect/sdk/manifest';
import { normalizeManifest } from '@dapp-connect/sdk/manifest';
import {
  createDemoConfig, DEFAULT_MANIFEST_GATEWAYS, DEMO_EVM_METHODS,
} from '../../../example/shared/config.ts';
import {
  buildDemoManifest, demoManifestRelativePath,
} from '../../../example/shared/demo-manifest.ts';

test('generated demo manifest files match deterministic bundle and paths', () => {
  const config = createDemoConfig();
  const bundle = buildDemoManifest({
    chainId: config.chainNumber,
    address: config.contract,
    methods: DEMO_EVM_METHODS,
  });
  expect(config.manifestCid).toBe(bundle.envelopeCid);
  expect(bundle.envelope.root['/']).toBe(bundle.rootCid);
  expect(parseManifestRoot(decodeManifestValue(bundle.rootBytes))).toEqual(bundle.root);
  expect(parseManifestEnvelope(decodeManifestValue(bundle.envelopeBytes))).toEqual(bundle.envelope);
  for (const side of ['dapp', 'wallet']) {
    const directory = new URL(`../../../example/${side}/public/manifest/`, import.meta.url);
    const meta = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8')) as {
      manifestCid: string; rootCid: string; paths: Record<string, string>;
    };
    expect(meta.manifestCid).toBe(bundle.envelopeCid);
    expect(meta.rootCid).toBe(bundle.rootCid);
    expect(Array.from(new Uint8Array(readFileSync(new URL('envelope.cbor', directory)))))
      .toEqual(Array.from(bundle.envelopeBytes));
    expect(Array.from(readFileSync(new URL(`blocks/${bundle.rootCid}`, directory))))
      .toEqual(Array.from(bundle.rootBytes));
    for (const leaf of bundle.leaves) {
      expect(Array.from(readFileSync(new URL(`blocks/${leaf.cid}`, directory))))
        .toEqual(Array.from(leaf.bytes));
    }
    expect(meta.paths.githubPages).toBe('./dapp-connect/dapp/manifest/envelope.cbor');
    expect(meta.paths.localBuild).toBe('./dapp/manifest/envelope.cbor');
    expect(meta.paths.localDev).toBe('./manifest/envelope.cbor');
  }
  expect(demoManifestRelativePath('http://localhost:5173/')).toBe('./manifest/envelope.cbor');
  expect(demoManifestRelativePath('http://localhost:4173/dapp/')).toBe('./dapp/manifest/envelope.cbor');
  expect(demoManifestRelativePath('https://0xc0de4c0ffee.github.io/dapp-connect/dapp/'))
    .toBe('./dapp-connect/dapp/manifest/envelope.cbor');
  for (const href of [
    'http://localhost:5173/',
    'http://localhost:4173/dapp/',
    'https://0xc0de4c0ffee.github.io/dapp-connect/dapp/',
  ]) {
    expect(normalizeManifest(demoManifestRelativePath(href))).toBe(demoManifestRelativePath(href));
  }
  expect(DEFAULT_MANIFEST_GATEWAYS).toContain('http://127.0.0.1:8080/ipfs/');
  expect(DEFAULT_MANIFEST_GATEWAYS).toContain('https://api.tacit.finance/ipfs/');
  expect(DEFAULT_MANIFEST_GATEWAYS).toContain('https://ipfs.filebase.io/ipfs/');
  expect(DEFAULT_MANIFEST_GATEWAYS).toContain('https://ipfs.orbitor.dev/ipfs/');
  expect(DEFAULT_MANIFEST_GATEWAYS).toContain('https://gateway.pinata.cloud/ipfs/');
});
