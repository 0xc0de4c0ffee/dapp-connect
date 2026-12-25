import { expect, test } from 'bun:test';
import {
  DAG_CBOR_CODEC,
  RAW_CODEC,
  cidBase32,
  createCid,
} from '@dapp-connect/sdk/ipld';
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

function streamed(bytes: Uint8Array, chunkSize = Math.max(1, bytes.length)): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      const end = Math.min(offset + chunkSize, bytes.length);
      controller.enqueue(bytes.slice(offset, end));
      offset = end;
    },
  });
}

function response(
  bytes: Uint8Array,
  contentType: string | null,
  overrides: Partial<ManifestFetchResponse> = {},
): ManifestFetchResponse {
  const copy = Uint8Array.from(bytes);
  return {
    status: 200,
    headers: { get: (name) => name.toLowerCase() === 'content-type' ? contentType : null },
    body: streamed(copy),
    arrayBuffer: async () => { throw new Error('arrayBuffer must not be called'); },
    ...overrides,
  };
}

function jsonResponse(value: unknown, contentType = 'application/json'): ManifestFetchResponse {
  return response(new TextEncoder().encode(JSON.stringify(value)), contentType);
}

const jsonWrapper = { envelope, root };

test('inline JSON wrappers reject before root retrieval', async () => {
  let seenAccept = '';
  await expect(fetchManifestHttp('https://app.example/manifest.json', {
    fetch: async (_url, init) => {
      seenAccept = init.headers.accept ?? '';
      return jsonResponse(jsonWrapper, 'application/json; charset=utf-8');
    },
  })).rejects.toThrow('media type');
  expect(seenAccept).toBe(MANIFEST_ACCEPT);
  expect(MANIFEST_ACCEPT).not.toContain('application/json');
});

test('preview loads a manifest and keeps presentation unverified', async () => {
  const preview = await loadManifestPresentation({
    manifest: './manifest.cbor',
    connectorOrigin: 'https://app.example',
    fetch: async () => response(encodeManifestEnvelope(envelope), 'application/cbor'),
    cidResolver: async () => encodeManifestRoot(root),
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
    fetch: async () => response(new Uint8Array(100), 'application/cbor'),
  })).rejects.toThrow('too large');
});

test('responses without a readable body are rejected before allocation', async () => {
  let buffered = 0;
  await expect(fetchManifestHttp('https://app.example/manifest', {
    fetch: async () => response(new Uint8Array(100), 'application/cbor', {
      body: null,
      arrayBuffer: async () => { buffered++; return new ArrayBuffer(100); },
    }),
  })).rejects.toThrow('body is missing');
  expect(buffered).toBe(0);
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

test('discovery binding and root content remain independent results', async () => {
  const location = await discoverManifest({
    connectorOrigin: 'https://app.example',
    manifest: './manifest.json',
  });
  const boundRoot: ManifestRoot = { ...root, description: 'separate root' };
  const result = await fetchManifest(location, {
    fetch: async () => response(encodeManifestEnvelope({
      version: 1, root: { '/': manifestRootCid(boundRoot) },
    }), 'application/cbor'),
    cidResolver: async () => encodeManifestRoot(boundRoot),
  });
  expect(location.binding).toEqual({ kind: 'origin', origin: 'https://app.example' });
  expect(result.root.description).toBe('separate root');
});

test('manifest HTTP URLs reject path traversal before fetching', async () => {
  for (const url of [
    'https://app.example/%252e%252e/secret',
    'https://app.example/%2e%2e%5csecret',
    'https://app.example/%25252e%25252e%25255csecret',
    'https://app.example/%2525252e%2525252e%2525255csecret',
  ]) {
    let fetched = 0;
    await expect(fetchManifest(
      { kind: 'http', url, binding: { kind: 'origin', origin: 'https://app.example' } } as never,
      { fetch: (async () => { fetched++; return jsonResponse({}); }) as unknown as typeof fetch },
    )).rejects.toThrow('path traversal');
    expect(fetched).toBe(0);
  }
});

function fetchRootViaEnvelope(
  rootCid: string,
  rootBytes: Uint8Array,
  options: Parameters<typeof fetchManifestCid>[1] = {},
) {
  const pair: ManifestEnvelope = { version: 1, root: { '/': rootCid } };
  const envBytes = encodeManifestEnvelope(pair);
  const envCid = manifestEnvelopeCid(pair);
  return fetchManifestCid({ cid: envCid }, {
    cidResolver: async (cid) => {
      if (cid === envCid) return { bytes: envBytes, mediaType: 'application/vnd.ercx.manifest+cbor' };
      if (cid === rootCid) return rootBytes;
      throw new Error('unexpected CID');
    },
    ...options,
  });
}

test('CID roots accept DAG-CBOR and keep extensions', async () => {
  const iconCid = cidBase32(createCid(new Uint8Array([1, 2, 3]), RAW_CODEC));
  const extended: ManifestRoot = {
    ...root,
    icon: { '/': iconCid },
    blocks: { [iconCid]: { size: 3, mediaType: 'image/png' } },
    'x-ext': 7,
  };
  const bytes = encodeManifestRoot(extended);
  const cid = cidBase32(createCid(bytes, DAG_CBOR_CODEC));
  const result = await fetchRootViaEnvelope(cid, bytes);
  expect(result.root.icon).toEqual({ '/': iconCid });
  expect(result.root['x-ext']).toBe(7);
});

test('CID roots reject wrong codec and noncanonical content', async () => {
  const minimal = encodeManifestRoot(root);
  // Raw roots are rejected before decoding.
  const rawCid = cidBase32(createCid(minimal, RAW_CODEC));
  await expect(fetchRootViaEnvelope(rawCid, minimal)).rejects.toThrow('codec');
  // A CID-valid but noncanonical DAG-CBOR block is rejected on decode:
  // 0xb8 0x01 is a one-entry map head with a non-shortest length.
  const noncanonical = new Uint8Array([0xb8, 0x01, 0x61, 0x61, 0x01]);
  await expect(fetchRootViaEnvelope(
    cidBase32(createCid(noncanonical, DAG_CBOR_CODEC)), noncanonical,
  )).rejects.toThrow();
});

test('root and envelope byte limits clamp caller overrides', async () => {
  const bytes = encodeManifestRoot(root);
  const cid = cidBase32(createCid(bytes, DAG_CBOR_CODEC));
  // A tighter caller limit is honored.
  await expect(fetchRootViaEnvelope(cid, bytes, { maxRootBytes: 16 }))
    .rejects.toThrow('too large');
  // A larger caller limit cannot exceed the draft ceiling.
  const oversized = new Uint8Array(300 * 1024);
  const bigCid = cidBase32(createCid(oversized, DAG_CBOR_CODEC));
  await expect(fetchRootViaEnvelope(bigCid, oversized, { maxRootBytes: 8 * 1024 * 1024 }))
    .rejects.toThrow('too large');
});

test('default manifest retrieval rejects an envelope with an invalid signature', async () => {
  const signedEnvelope: ManifestEnvelope = {
    version: 1,
    root: { '/': rootCid },
    signatures: [{
      signer: `nostr:1237:${'11'.repeat(32)}`,
      signature: '00'.repeat(64),
    }],
  };
  const envelopeBytes = encodeManifestEnvelope(signedEnvelope);
  const rootBytes = encodeManifestRoot(root);
  const envCid = manifestEnvelopeCid(signedEnvelope);
  await expect(fetchManifestCid(
    { cid: envCid },
    {
      cidResolver: async (cid) => (cid === envCid ? envelopeBytes : rootBytes),
    },
  )).rejects.toThrow('signature is invalid');
});
