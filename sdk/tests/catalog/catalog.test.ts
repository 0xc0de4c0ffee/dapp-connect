import { describe, expect, test } from 'bun:test';
import {
  loadCatalog, parseCatalog, parseDapp, registry, withManifest, type DappInfo,
} from '@dapp-connect/sdk';

const dapp: DappInfo = {
  id: 'example',
  name: 'Example',
  url: 'https://example.com',
  icon: 'https://example.com/icon.png',
};

describe('SDK dapp catalog', () => {
  test('validates curated dapp info and resolves by id or origin', () => {
    const catalog = parseCatalog({
      version: 1,
      dapps: [dapp, { ...dapp, id: 'second', url: 'https://second.example/path' }],
    });
    const entries = registry(catalog);
    expect(entries.resolve({ id: 'EXAMPLE' })?.name).toBe('Example');
    expect(entries.resolve({ origin: 'https://second.example' })?.id).toBe('second');
    expect(entries.metadata('example')).toEqual({
      name: 'Example', url: 'https://example.com/', image: 'https://example.com/icon.png',
    });
    const curated = withManifest(parseDapp(dapp), {
      v: 1,
      chainId: '0x1',
      contracts: [{
        address: '0x0000000000000000000000000000000000000001',
        functions: [{ signature: 'balanceOf(address)', kind: 'read' }],
      }],
    });
    expect(curated.manifest?.contracts[0]?.functions[0]?.selector).toBe('0x70a08231');
    expect(() => parseDapp({ ...dapp, url: 'javascript:alert(1)' })).toThrow('http(s)');
    expect(() => parseCatalog({ version: 1, dapps: [dapp, dapp] })).toThrow('duplicated');
  });

  test('loads an external catalog without following redirects', async () => {
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://catalog.example/dapps.json');
      expect(init?.redirect).toBe('error');
      return new Response(JSON.stringify({ version: 1, dapps: [dapp] }));
    }) as typeof fetch;
    const catalog = await loadCatalog('https://catalog.example/dapps.json', fetcher);
    expect(catalog.dapps[0]?.id).toBe('example');
  });

  test('rejects a catalog without a readable body before buffering', async () => {
    let buffered = 0;
    const noBody = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => { buffered++; return new ArrayBuffer(10); },
    })) as unknown as typeof fetch;
    await expect(loadCatalog('https://catalog.example/dapps.json', noBody))
      .rejects.toThrow('body is missing');
    expect(buffered).toBe(0);
  });

  test('rejects catalogs by declared or streamed size before parsing', async () => {
    const declared = (async () => new Response('{}', {
      headers: { 'content-length': String(1_048_577) },
    })) as unknown as typeof fetch;
    await expect(loadCatalog('https://catalog.example/dapps.json', declared))
      .rejects.toThrow('too large');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1_048_577));
        controller.close();
      },
    });
    const streamed = (async () => new Response(stream)) as unknown as typeof fetch;
    await expect(loadCatalog('https://catalog.example/dapps.json', streamed))
      .rejects.toThrow('too large');
  });
});
