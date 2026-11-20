import { expect, test } from 'bun:test';
import { cidBase32, createCid } from '@dapp-connect/sdk/ipld';
import {
  MANIFEST_ACCEPT,
  discoverManifest,
  encodeManifestEnvelope,
  encodeManifestRoot,
  fetchManifest,
  fetchManifestCid,
  fetchManifestHttp,
  loadManifestPresentation,
  manifestEnvelopeCid,
  manifestRootCid,
  type ManifestEnvelope,
  type ManifestFetchResponse,
  type ManifestRoot,
} from '@dapp-connect/sdk/manifest';

const root: ManifestRoot = { version: 1, name: 'Example', updatedAt: 0 };
const rootCid = manifestRootCid(root);
const envelope: ManifestEnvelope = { version: 1, root: { '/': rootCid } };

function response(
  bytes: Uint8Array,
  contentType: string | null,
  overrides: Partial<ManifestFetchResponse> = {},
): ManifestFetchResponse {
  const copy = Uint8Array.from(bytes);
  return {
    status: 200,
    headers: { get: (name) => name.toLowerCase() === 'content-type' ? contentType : null },
    arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
    ...overrides,
  };
}

function jsonResponse(value: unknown, contentType = 'application/json'): ManifestFetchResponse {
  return response(new TextEncoder().encode(JSON.stringify(value)), contentType);
}

const jsonWrapper = { envelope, root };

test('JSON wrapper fetches and binds the root CID', async () => {
  let seenAccept = '';
  const result = await fetchManifestHttp('https://app.example/manifest.json', {
    fetch: async (_url, init) => {
      seenAccept = init.headers.accept ?? '';
      return jsonResponse(jsonWrapper, 'application/json; charset=utf-8');
    },
  });
  expect(seenAccept).toBe(MANIFEST_ACCEPT);
  expect(result.root.name).toBe('Example');
  expect(result.envelope.root['/']).toBe(rootCid);
  expect(result.mediaType).toBe('application/json');
});

test('preview loads a manifest and keeps presentation unverified', async () => {
  const preview = await loadManifestPresentation({
    manifest: './manifest.json',
    authority: 'app.wei',
    connectorOrigin: 'https://app.example',
    fetch: async () => jsonResponse(jsonWrapper),
  });
  expect(preview.location.kind).toBe('http');
  expect(preview.presentation).toMatchObject({
    metadata: 'unverified',
    authorization: 'never',
    name: 'Example',
  });
});

test('HTTP retrieval rejects redirects, non-200, bad media types, and bad URLs', async () => {
  await expect(fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(new Uint8Array(), 'application/json', { status: 302 }),
  })).rejects.toThrow('status');

  await expect(fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(new Uint8Array(), 'application/json', { redirected: true }),
  })).rejects.toThrow('redirect');

  await expect(fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(new Uint8Array(), 'text/html'),
  })).rejects.toThrow('media type');

  await expect(fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(new Uint8Array(), null),
  })).rejects.toThrow('media type');

  await expect(fetchManifestHttp('https://app.example/manifest?x=1', { fetch: async () => jsonResponse(jsonWrapper) }))
    .rejects.toThrow('URL');
  await expect(fetchManifestHttp('https://user:pass@app.example/manifest', { fetch: async () => jsonResponse(jsonWrapper) }))
    .rejects.toThrow('URL');
  await expect(fetchManifestHttp('http://app.example/manifest', { fetch: async () => jsonResponse(jsonWrapper) }))
    .rejects.toThrow('HTTPS');
});

test('responses are bounded by the envelope limit', async () => {
  await expect(fetchManifestHttp('https://app.example/manifest', {
    maxEnvelopeBytes: 64,
    fetch: async () => jsonResponse({ envelope, root, padding: 'x'.repeat(100) }),
  })).rejects.toThrow('too large');
});

test('CBOR envelope retrieves and verifies the root block', async () => {
  const envBytes = encodeManifestEnvelope(envelope);
  const rootBytes = encodeManifestRoot(root);
  const requested: string[] = [];
  const result = await fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(envBytes, 'application/cbor'),
    cidResolver: async (cid) => {
      requested.push(cid);
      if (cid !== rootCid) throw new Error('unexpected CID');
      return rootBytes;
    },
  });
  expect(requested).toEqual([rootCid]);
  expect(result.root.name).toBe('Example');
  expect(result.mediaType).toBe('application/cbor');
});

test('CID envelopes verify the requested multihash before decoding', async () => {
  const envBytes = encodeManifestEnvelope(envelope);
  const rootBytes = encodeManifestRoot(root);
  const envCid = manifestEnvelopeCid(envelope);
  const result = await fetchManifestCid({ cid: envCid }, {
    cidResolver: async (cid) => {
      if (cid === envCid) return { bytes: envBytes, mediaType: 'application/vnd.ercx.manifest+cbor' };
      if (cid === rootCid) return rootBytes;
      throw new Error('unexpected CID');
    },
  });
  expect(result.envelopeCid).toBe(envCid);
  expect(result.root.name).toBe('Example');

  await expect(fetchManifestCid({ cid: envCid }, {
    cidResolver: async () => envBytes.slice(0, -1),
  })).rejects.toThrow('does not match');

  const rawCid = cidBase32(createCid(envBytes));
  await expect(fetchManifestCid({ cid: rawCid }, {
    cidResolver: async () => envBytes,
  })).rejects.toThrow('codec');
});

test('a fixed content-root path is parsed without claiming an envelope CID', async () => {
  const result = await fetchManifestCid(
    { cid: rootCid, path: ['.well-known', 'ercx-manifest'] },
    {
      cidResolver: async (cid, path) => {
        expect(cid).toBe(rootCid);
        expect(path).toEqual(['.well-known', 'ercx-manifest']);
        return { bytes: new TextEncoder().encode(JSON.stringify(jsonWrapper)), mediaType: 'application/json' };
      },
    },
  );
  expect(result.root.name).toBe('Example');
  expect(result.envelopeCid).toBeUndefined();
});

test('CID retrieval times out and never falls back', async () => {
  const envCid = manifestEnvelopeCid(envelope);
  await expect(fetchManifestCid({ cid: envCid }, {
    timeoutMs: 10,
    cidResolver: () => new Promise<Uint8Array>(() => undefined),
  })).rejects.toThrow('timed out');
});

test('HTTP fetch times out through the abort signal', async () => {
  await expect(fetchManifestHttp('https://app.example/manifest', {
    timeoutMs: 10,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  })).rejects.toThrow('timed out');
});

test('discovery binding and root origin remain independent results', async () => {
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: './manifest.json',
  });
  const boundRoot: ManifestRoot = { ...root, origin: 'https://different.example' };
  const result = await fetchManifest(location, {
    fetch: async () => jsonResponse({
      envelope: { version: 1, root: { '/': manifestRootCid(boundRoot) } },
      root: boundRoot,
    }),
  });
  expect(location.binding).toEqual({ kind: 'origin', origin: 'https://app.example' });
  expect(result.root.origin).toBe('https://different.example');
});

test('manifest HTTP URLs reject path traversal before fetching', async () => {
  for (const url of [
    'https://app.example/%252e%252e/secret',
    'https://app.example/%2e%2e%5csecret',
    'https://app.example/%25252e%25252e%25255csecret',
  ]) {
    let fetched = 0;
    await expect(fetchManifest(
      { kind: 'http', url, binding: { kind: 'origin', origin: 'https://app.example' } } as never,
      { fetch: (async () => { fetched++; return jsonResponse({}); }) as unknown as typeof fetch },
    )).rejects.toThrow('path traversal');
    expect(fetched).toBe(0);
  }
});
