import { expect, test } from 'bun:test';
import { cidBase32, createCid } from '@dapp-connect/sdk/ipld';
import {
  createGatewayCidResolver,
  createHttpFetch,
  type ManifestFetchInit,
  type ManifestFetchResponse,
} from '@dapp-connect/sdk/manifest';

const payload = new TextEncoder().encode('{"abi":[]}');
const cid = cidBase32(createCid(payload));

function response(
  bytes: Uint8Array,
  overrides: Partial<ManifestFetchResponse> = {},
): ManifestFetchResponse {
  const copy = Uint8Array.from(bytes);
  return {
    status: 200,
    headers: { get: () => null },
    body: streamed(copy, Math.max(1, copy.length)),
    arrayBuffer: async () => { throw new Error('arrayBuffer must not be called'); },
    ...overrides,
  };
}

function streamed(bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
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

test('gateway resolver builds canonical URLs and verifies the multihash', async () => {
  const requested: string[] = [];
  const resolver = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async (url) => {
      requested.push(url);
      return response(payload);
    },
  });

  const bytes = await resolver(cid);
  if (!(bytes instanceof Uint8Array)) throw new Error('expected raw bytes');
  expect(new TextDecoder().decode(bytes)).toBe('{"abi":[]}');
  expect(requested).toEqual([`https://gateway.example/ipfs/${cid}`]);

  await expect(resolver(cid, ['a b', 'meta.json'])).rejects.toThrow('cannot verify a path');
  expect(requested).toHaveLength(1);
});

test('gateway resolver rejects unsafe gateways and invalid CIDs', async () => {
  expect(() => createGatewayCidResolver({ gateway: 'http://gateway.example/ipfs' }))
    .toThrow('HTTPS');
  expect(() => createGatewayCidResolver({ gateway: 'https://user:pass@gateway.example/ipfs' }))
    .toThrow('invalid');
  expect(() => createGatewayCidResolver({ gateway: 'https://gateway.example/ipfs?x=1' }))
    .toThrow('invalid');
  expect(() => createGatewayCidResolver({ gateway: 'not a url' })).toThrow('invalid');

  const resolver = createGatewayCidResolver({
    gateway: 'http://127.0.0.1:8080/ipfs',
    fetch: async () => response(payload),
  });
  await expect(resolver('not-a-cid')).rejects.toThrow('CID');
});

test('gateway resolver rejects redirects, bad status, and cross-origin final URLs', async () => {
  const redirect = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(payload, { status: 302 }),
  });
  await expect(redirect(cid)).rejects.toThrow('redirect');

  const flagged = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(payload, { redirected: true }),
  });
  await expect(flagged(cid)).rejects.toThrow('redirect');

  const failed = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(payload, { status: 500 }),
  });
  await expect(failed(cid)).rejects.toThrow('status');

  const crossOrigin = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(payload, { url: 'https://other.example/ipfs/file' }),
  });
  await expect(crossOrigin(cid)).rejects.toThrow('redirect');
});

test('gateway resolver bounds declared and streamed responses', async () => {
  const declared = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    maxBytes: 8,
    fetch: async () => response(payload, {
      headers: { get: (name) => name.toLowerCase() === 'content-length' ? String(payload.length) : null },
    }),
  });
  await expect(declared(cid)).rejects.toThrow('too large');

  const streamedTooLarge = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    maxBytes: 8,
    fetch: async () => response(payload, { body: streamed(payload, 3) }),
  });
  await expect(streamedTooLarge(cid)).rejects.toThrow('too large');
});

test('gateway resolver rejects responses without a readable body', async () => {
  let buffered = 0;
  const resolver = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(payload, {
      body: null,
      arrayBuffer: async () => { buffered++; return new ArrayBuffer(payload.length); },
    }),
  });
  await expect(resolver(cid)).rejects.toThrow('body is missing');
  expect(buffered).toBe(0);
});

test('gateway resolver cannot raise the caller byte bound', async () => {
  const oversized = new Uint8Array(1024 * 1024 + 1);
  const oversizedCid = cidBase32(createCid(oversized));
  const resolver = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    // Above the manifest block ceiling; must be clamped, not honored.
    maxBytes: 8 * 1024 * 1024,
    fetch: async () => response(oversized, {
      headers: { get: (name) => name.toLowerCase() === 'content-length' ? String(oversized.length) : null },
    }),
  });
  await expect(resolver(oversizedCid)).rejects.toThrow('too large');
});

test('gateway resolver rejects a multihash mismatch', async () => {
  const resolver = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    fetch: async () => response(new TextEncoder().encode('{"abi":[1]}')),
  });
  await expect(resolver(cid)).rejects.toThrow('does not match');
});

test('gateway resolver aborts a stalled fetch after the timeout', async () => {
  const resolver = createGatewayCidResolver({
    gateway: 'https://gateway.example/ipfs',
    timeoutMs: 10,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  await expect(resolver(cid)).rejects.toThrow('timed out');
});

test('createHttpFetch forces manual redirects and forwards the abort signal', async () => {
  let seen: ManifestFetchInit | undefined;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seen = init as unknown as ManifestFetchInit;
    return response(payload) as unknown as Response;
  }) as unknown as typeof fetch;

  const adapter = createHttpFetch(fetchImpl);
  const controller = new AbortController();
  const result = await adapter('https://app.example/manifest', {
    headers: { accept: 'application/json' },
    redirect: 'manual',
    signal: controller.signal,
  });
  expect(seen?.headers.accept).toBe('application/json');
  expect(seen?.redirect).toBe('manual');
  expect(seen?.signal).toBe(controller.signal);
  expect(result.status).toBe(200);
});
