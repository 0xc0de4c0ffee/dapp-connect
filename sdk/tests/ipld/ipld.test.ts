import { expect, test } from 'bun:test';
import {
  BlockExchange,
  BlockStore,
  base32,
  chunkPayload,
  createCid,
  encodeDescriptor,
  encodeRef,
  parseCid,
  parseDescriptor,
  parseRef,
  base36,
  readVarint,
  serveBlocks,
  varint,
  DAG_CBOR_CODEC,
} from '@dapp-connect/sdk/ipld';
import { DebugRecorder } from 'dapp-connect/shared';

const EMPTY_CID = 'k2cwueebp9wws0fnm29jatrrbqocjaivp132efhd99cd5phw2odywbit';
const HELLO_CID = 'k2cwue9rqdypmt3thjky14z1tk9fi9f0o5w7b3ofitdewlcf87lismqs';
const HELLO_B32 = 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq';
const HELLO_DIGEST = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';

test('CIDv1 matches known vectors and round-trips', () => {
  expect(createCid(new Uint8Array()).text).toBe(EMPTY_CID);
  const hello = createCid(new TextEncoder().encode('hello'));
  expect(hello.text).toBe(HELLO_CID);
  expect(base32(hello.bytes)).toBe(HELLO_B32.slice(1));
  expect(parseCid(HELLO_B32)).toEqual({ codec: 0x55, digest: hello.bytes.subarray(4) });
  expect(() => parseCid(`k0${HELLO_CID.slice(1)}`)).toThrow('not canonical');
  expect(() => parseCid(`${HELLO_B32.slice(0, -1)}r`)).toThrow('not canonical');
  const parsed = parseCid(HELLO_CID);
  expect(parsed.codec).toBe(0x55);
  expect(Buffer.from(parsed.digest).toString('hex')).toBe(HELLO_DIGEST);
  expect(createCid(new Uint8Array(), DAG_CBOR_CODEC).bytes[1]).toBe(0x71);
  for (const value of [0, 1, 127, 128, 255, 300, 16_384, 4_294_967_295]) {
    expect(readVarint(varint(value))).toEqual({ value, offset: varint(value).length });
  }
  expect(() => readVarint(Uint8Array.from([0x81, 0x00]))).toThrow('canonical');
  const noncanonical = Uint8Array.from([
    0x81, 0x00, 0x55, 0x12, 0x20, ...new Array(32).fill(0),
  ]);
  expect(() => parseCid(`k${base36(noncanonical)}`)).toThrow('canonical');
});

test('block store, chunking, references and descriptors are bounded', () => {
  const store = new BlockStore(2, 160_000);
  const a = store.put(new Uint8Array([1]));
  const b = store.put(new Uint8Array([2]));
  expect(store.has(a.text)).toBe(true);
  store.put(new Uint8Array([3]));
  expect(store.size()).toBe(2);
  expect(store.has(b.text)).toBe(true);

  expect(chunkPayload(new Uint8Array(70_000)).length).toBe(2);
  expect(() => chunkPayload(new Uint8Array(10), 1_000)).toThrow('Chunk size is invalid');
  expect(() => chunkPayload(new Uint8Array(9 * 1_048_576))).toThrow('Payload is too large');

  const source = Uint8Array.from([1, 2, 3]);
  const immutable = store.put(source);
  source[0] = 9;
  expect(store.get(immutable.text)?.bytes).toEqual(Uint8Array.from([1, 2, 3]));
  const returned = store.get(immutable.text)!;
  returned.bytes[0] = 7;
  expect(store.get(immutable.text)?.bytes).toEqual(Uint8Array.from([1, 2, 3]));

  expect(parseRef(encodeRef(HELLO_CID))).toEqual({ cid: HELLO_CID, path: [] });
  expect(parseRef(`ipfs://${HELLO_CID}/a/b`)).toEqual({ cid: HELLO_CID, path: ['a', 'b'] });
  expect(() => parseRef('ipfs://not-a-cid')).toThrow('Payload reference is invalid');

  const descriptor = encodeDescriptor({ cid: HELLO_CID, size: 5 });
  expect(parseDescriptor(descriptor)).toEqual({ v: 1, cid: HELLO_CID, size: 5 });
  expect(() => parseDescriptor('{"v":2}')).toThrow('Payload descriptor is invalid');
});

test('block exchange serves and verifies blocks', async () => {
  const exchange = new BlockExchange();
  const cid = exchange.put(new TextEncoder().encode('hello')).text;
  const served = exchange.serve(cid);
  expect(served.cid).toBe(cid);
  expect(Buffer.from(served.data, 'base64').toString()).toBe('hello');
  expect(() => exchange.serve(EMPTY_CID)).toThrow('ipld_block_missing');

  const requester = {
    request: async (request: { method: string; params?: unknown }) => {
      expect(request.method).toBe('ipld_get');
      return exchange.serve(cid);
    },
  };
  const client = new BlockExchange(new BlockStore(), requester);
  expect(new TextDecoder().decode(await client.requestBlock(cid))).toBe('hello');
  expect(client.has(cid)).toBe(true);

  const tampered = {
    request: async () => ({ cid, size: 5, data: Buffer.from('HELLO').toString('base64') }),
  };
  await expect(new BlockExchange(new BlockStore(), tampered).requestBlock(cid))
    .rejects.toThrow('ipld_block_hash_mismatch');

  let handler: ((params: string[]) => string | Promise<string>) | undefined;
  serveBlocks({ handle: (_method, value) => { handler = value as typeof handler; } }, exchange);
  expect(handler).toBeDefined();
  expect(JSON.parse(await handler!([JSON.stringify({ cid })])).cid).toBe(cid);
  expect((await exchange.serveRef({ cid })).cid).toBe(cid);
  expect((await exchange.serveRef(`ipfs://${cid}`)).size).toBe(5);
  await expect(handler!([JSON.stringify({ cid: 'not-a-cid' })])).rejects.toThrow();
  await expect(handler!([JSON.stringify({ cid, path: [null] })]))
    .rejects.toThrow('ipld_request_invalid');
  expect(exchange.descriptor({ cid, size: 5 })).toEqual({ cid, size: 5 });
  await expect(new BlockExchange().requestBlock(cid)).rejects.toThrow('requester');
  await expect(exchange.serveRef({ cid, path: ['x'] })).rejects.toThrow();
  await expect(exchange.serveRef({ cid: 'bad', path: [] })).rejects.toThrow();

  const oversized = new BlockExchange(new BlockStore(), {
    request: async () => ({ cid, size: 5, data: 'A'.repeat(2_796_205) }),
  });
  await expect(oversized.requestBlock(cid)).rejects.toThrow('Block response is invalid');
});

test('block exchange diagnostics expose sizes but not block contents', async () => {
  const recorder = new DebugRecorder();
  const source = new BlockExchange(new BlockStore(), undefined, recorder.handler);
  const bytes = new TextEncoder().encode('private block contents');
  const cid = source.put(bytes).text;
  const client = new BlockExchange(new BlockStore(), {
    request: async () => source.serve(cid),
  }, recorder.handler);
  await client.requestBlock(cid);
  await client.requestBlock(cid);
  const events = recorder.snapshot();
  expect(events.some((event) => event.action === 'block_requested')).toBe(true);
  expect(events.some((event) => event.action === 'block_verified')).toBe(true);
  expect(events.some((event) => event.action === 'cache_hit')).toBe(true);
  expect(JSON.stringify(events)).not.toContain('private block contents');
});

test('block store and exchange resolve the same CID in base32 or base36 form', async () => {
  const exchange = new BlockExchange();
  const bytes = new TextEncoder().encode('hello');
  const cid = exchange.put(bytes);
  const base32Text = `bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq`;
  expect(parseCid(cid.text).digest).toEqual(parseCid(base32Text).digest);
  expect(exchange.has(base32Text)).toBe(true);
  expect(exchange.serve(base32Text).cid).toBe(base32Text);
  const client = new BlockExchange(new BlockStore(), {
    request: async () => ({ cid: base32Text, size: bytes.length, data: 'aGVsbG8=' }),
  });
  await client.requestBlock(base32Text);
  expect(client.has(base32Text)).toBe(true);
  expect(client.has(cid.text)).toBe(true);
});
