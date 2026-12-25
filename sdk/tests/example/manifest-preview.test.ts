import { expect, test } from 'bun:test';
import {
  encodeManifestEnvelope, encodeManifestRoot, manifestRootCid, type ManifestPresentation,
} from '@dapp-connect/sdk/manifest';
import {
  createManifestPreviewController, previewDemoManifest,
  type DemoManifestPreviewInput,
} from '../../../example/shared/manifest-preview.ts';

const input: DemoManifestPreviewInput = {
  manifest: './manifest.json',
};

function fakeElement(): HTMLElement {
  return { hidden: true, textContent: '' } as unknown as HTMLElement;
}

function presentation(name: string): ManifestPresentation {
  return {
    metadata: 'unverified',
    authorization: 'never',
    warning: '',
    name,
    methods: [],
    contracts: [],
    blocks: [],
    updatedAt: 0,
  };
}

function deferredLoader() {
  const calls: Array<{
    resolve: (value: ManifestPresentation) => void;
    reject: (error: unknown) => void;
  }> = [];
  const load = () => new Promise<ManifestPresentation>((resolve, reject) => {
    calls.push({ resolve, reject });
  });
  return { calls, load };
}

test('manifest preview keeps only the latest refresh when loads race', async () => {
  const element = fakeElement();
  const { calls, load } = deferredLoader();
  const controller = createManifestPreviewController(element, load);

  void controller.refresh(input);
  void controller.refresh(input);
  expect(element.hidden).toBe(false);
  expect(element.textContent).toBe('Manifest preview: loading…');
  // The newer load resolves first; the stale load resolves after and must not write.
  calls[1]!.resolve(presentation('Latest'));
  await Promise.resolve();
  expect(element.textContent).toContain('Latest');
  calls[0]!.resolve(presentation('Stale'));
  await Promise.resolve();
  expect(element.textContent).toContain('Latest');
  expect(element.textContent).toContain('not authorization');
});

test('manifest preview clearing during a pending load stays hidden and empty', async () => {
  const element = fakeElement();
  const { calls, load } = deferredLoader();
  const controller = createManifestPreviewController(element, load);
  void controller.refresh(input);
  void controller.refresh(undefined);
  expect(element.hidden).toBe(true);
  expect(element.textContent).toBe('');
  calls[0]!.resolve(presentation('Stale'));
  await Promise.resolve();
  expect(element.hidden).toBe(true);
  expect(element.textContent).toBe('');
});

test('manifest preview reports a load error only for the latest refresh', async () => {
  const element = fakeElement();
  const { calls, load } = deferredLoader();
  const controller = createManifestPreviewController(element, load);
  void controller.refresh(input);
  void controller.refresh(input);
  // A stale rejection must not overwrite the newer pending load.
  calls[0]!.reject(new Error('stale failure'));
  await Promise.resolve();
  expect(element.textContent).toBe('Manifest preview: loading…');
  calls[1]!.reject(new Error('no manifest'));
  await Promise.resolve();
  expect(element.hidden).toBe(false);
  expect(element.textContent).toBe('Manifest preview unavailable: no manifest');
});

test('previewDemoManifest binds explicit relative manifest path to origin and gateway', async () => {
  const original = globalThis.fetch;
  const root = { version: 1 as const, name: 'Demo', updatedAt: 0 };
  const rootBytes = encodeManifestRoot(root);
  const rootCid = manifestRootCid(root);
  const envelope = encodeManifestEnvelope({ version: 1, root: { '/': rootCid } });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://app.example/manifest.cbor') {
      return new Response(new Uint8Array(envelope).buffer as ArrayBuffer, {
        status: 200, headers: { 'content-type': 'application/cbor' },
      });
    }
    if (url === `https://gateway.example/ipfs/${rootCid}`) {
      return new Response(new Uint8Array(rootBytes).buffer as ArrayBuffer, { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
  try {
    const presentation = await previewDemoManifest({
      manifest: './manifest.cbor',
      origin: 'https://app.example',
      gateway: 'https://gateway.example/ipfs/',
    });
    expect(presentation).toMatchObject({ name: 'Demo', metadata: 'unverified', authorization: 'never' });
    await expect(previewDemoManifest({
      manifest: 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky',
    })).rejects.toThrow('VITE_MANIFEST_GATEWAY');
  } finally {
    globalThis.fetch = original;
  }
});

test('previewDemoManifest falls back to a same-origin envelope and static blocks', async () => {
  const original = globalThis.fetch;
  const root = { version: 1 as const, name: 'Fallback Demo', updatedAt: 0 };
  const rootBytes = encodeManifestRoot(root);
  const rootCid = manifestRootCid(root);
  const envelope = encodeManifestEnvelope({ version: 1, root: { '/': rootCid } });
  const manifestCid = 'bafyreiadcbmse5wbd4xi3ogv2oycgz4sr54u7jgfy2hwrdjfozw6jdhv2a';
  // Compute the envelope CID over the fixture bytes by testing fallback only
  // when the fallback bytes match the requested CID. Use the fixture CID for
  // the envelope by requesting the CID of these exact bytes.
  const { createCid, cidBase32, DAG_CBOR_CODEC } = await import('@dapp-connect/sdk/ipld');
  const actualCid = cidBase32(createCid(envelope, DAG_CBOR_CODEC));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/ipfs/')) throw new Error('gateway unavailable');
    if (url === 'https://app.example/manifest/envelope.cbor') {
      return new Response(new Uint8Array(envelope).buffer as ArrayBuffer, {
        status: 200, headers: { 'content-type': 'application/cbor' },
      });
    }
    if (url === `https://app.example/manifest/blocks/${rootCid}`) {
      return new Response(new Uint8Array(rootBytes).buffer as ArrayBuffer, { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
  try {
    const presentation = await previewDemoManifest({
      manifest: actualCid,
      origin: 'https://app.example',
      gateways: ['https://gateway.example/ipfs/'],
      fallbackManifest: './manifest/envelope.cbor',
    });
    expect(presentation).toMatchObject({ name: 'Fallback Demo', metadata: 'unverified' });
    expect(actualCid).not.toBe(manifestCid);
  } finally {
    globalThis.fetch = original;
  }
});
