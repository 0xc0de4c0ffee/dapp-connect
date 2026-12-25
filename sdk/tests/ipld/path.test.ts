import { expect, test } from 'bun:test';
import { BlockStore, DAG_CBOR_CODEC, createCid } from '@dapp-connect/sdk/ipld';
import { decodeDagCbor, type DagValue } from '@dapp-connect/sdk/ipld';
import { resolvePath } from '@dapp-connect/sdk/ipld';

const utf8 = new TextEncoder();

function head(major: number, value: number): number[] {
  if (value < 24) return [(major << 5) | value];
  if (value < 0x100) return [(major << 5) | 24, value];
  if (value < 0x10000) return [(major << 5) | 25, value >>> 8, value & 0xff];
  return [
    (major << 5) | 26,
    Math.floor(value / 0x1000000) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

function cborText(value: string): number[] {
  const bytes = utf8.encode(value);
  return [...head(3, bytes.length), ...bytes];
}

function cborBytes(value: Uint8Array): number[] {
  return [...head(2, value.length), ...value];
}

function cborArray(items: number[][]): number[] {
  return [...head(4, items.length), ...items.flat()];
}

function cborMap(entries: [string, number[]][]): number[] {
  const out = head(5, entries.length);
  for (const [key, value] of entries) out.push(...cborText(key), ...value);
  return out;
}

function cborLink(cid: { bytes: Uint8Array }): number[] {
  return [...head(6, 42), ...cborBytes(Uint8Array.from([0x00, ...cid.bytes]))];
}

function fixture() {
  const store = new BlockStore();
  const rawBytes = utf8.encode('raw-value');
  const raw = store.put(rawBytes);
  const childBytes = Uint8Array.from(cborMap([['data', cborLink(raw)]]));
  const child = store.put(childBytes, DAG_CBOR_CODEC);
  const rootBytes = Uint8Array.from(cborMap([
    ['a', cborArray([cborText('zero'), cborLink(child)])],
    ['b', cborLink(raw)],
    ['count', head(0, 7)],
  ]));
  const root = store.put(rootBytes, DAG_CBOR_CODEC);
  const exchange = {
    store,
    requestBlock: async (_cid: string): Promise<Uint8Array> => {
      throw new Error('ipld_block_missing');
    },
  };
  return { store, raw, rawBytes, child, childBytes, root, rootBytes, exchange };
}

test('decodes dag-cbor values and tag-42 links', () => {
  const { rootBytes, child, raw } = fixture();
  const decoded = decodeDagCbor(rootBytes);
  expect(decoded).toBeInstanceOf(Map);
  const map = decoded as Map<string, DagValue>;
  expect(map.get('count')).toBe(7);
  const list = map.get('a') as DagValue[];
  expect(list[0]).toBe('zero');
  expect(list[1]).toEqual({ link: child.text });
  expect(map.get('b')).toEqual({ link: raw.text });

  const big = decodeDagCbor(Uint8Array.from([0x1b, 0x80, 0, 0, 0, 0, 0, 0, 0]));
  expect(big).toBe(9_223_372_036_854_775_808n);
});

test('rejects malformed dag-cbor', () => {
  expect(() => decodeDagCbor(Uint8Array.from([...cborText('x'), 0x00])))
    .toThrow('Payload reference is invalid');
  expect(() => decodeDagCbor(Uint8Array.from([0xc1, 0x00])))
    .toThrow('Payload reference is invalid');
  expect(() => decodeDagCbor(Uint8Array.from([0x9f, 0xff])))
    .toThrow('Payload reference is invalid');
  expect(() => decodeDagCbor(Uint8Array.from([0xa1, 0x01, 0x02])))
    .toThrow('Payload reference is invalid');
  expect(() => decodeDagCbor(Uint8Array.from([0xfb, 0, 0, 0, 0, 0, 0, 0, 0])))
    .toThrow('Payload reference is invalid');
  expect(() => decodeDagCbor(new Uint8Array(8 * 1_048_576 + 1)))
    .toThrow('Payload is too large');
});

test('requires canonical dag-cbor integer, length and tag encodings', () => {
  const nonminimal = [
    [0x18, 0x17],
    [0x19, 0x00, 0xff],
    [0x1a, 0x00, 0x00, 0xff, 0xff],
    [0x1b, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff],
    [0x78, 0x01, 0x61],
    [0xb8, 0x00],
    [0xd9, 0x00, 0x2a, 0x41, 0x00],
  ];
  for (const bytes of nonminimal) {
    expect(() => decodeDagCbor(Uint8Array.from(bytes)))
      .toThrow('Payload reference is invalid');
  }
});

test('decodes canonical dag-cbor maps with mixed key lengths and rejects invalid UTF-8', () => {
  const valid = Uint8Array.from(cborMap([
    ['b', head(0, 1)],
    ['10', head(0, 2)],
    ['aa', head(0, 3)],
    ['x'.repeat(24), head(0, 4)],
  ]));
  const decoded = decodeDagCbor(valid) as Map<string, DagValue>;
  expect([...decoded.keys()]).toEqual(['b', '10', 'aa', 'x'.repeat(24)]);
  expect(() => decodeDagCbor(Uint8Array.from([0x61, 0xff]))).toThrow('Payload reference is invalid');
});

test('requires deterministic dag-cbor map key order', () => {
  const valid = Uint8Array.from(cborMap([
    ['b', head(0, 1)],
    ['aa', head(0, 2)],
  ]));
  expect(decodeDagCbor(valid)).toEqual(new Map([['b', 1], ['aa', 2]]));

  const wrongLengthOrder = Uint8Array.from(cborMap([
    ['aa', head(0, 1)],
    ['b', head(0, 2)],
  ]));
  expect(() => decodeDagCbor(wrongLengthOrder)).toThrow('Payload reference is invalid');

  const wrongLexicalOrder = Uint8Array.from(cborMap([
    ['b', head(0, 1)],
    ['a', head(0, 2)],
  ]));
  expect(() => decodeDagCbor(wrongLexicalOrder)).toThrow('Payload reference is invalid');

  const duplicate = Uint8Array.from(cborMap([
    ['a', head(0, 1)],
    ['a', head(0, 2)],
  ]));
  expect(() => decodeDagCbor(duplicate)).toThrow('Payload reference is invalid');
});

test('resolves arrays, links, linked paths and terminal values', async () => {
  const { root, rootBytes, child, childBytes, raw, rawBytes, exchange } = fixture();

  const linked = await resolvePath(exchange, root.text, ['a', '1']);
  expect(linked.cid).toBe(child.text);
  expect(linked.codec).toBe(DAG_CBOR_CODEC);
  expect(linked.bytes).toEqual(childBytes);

  const through = await resolvePath(exchange, root.text, ['a', '1', 'data']);
  expect(through.cid).toBe(raw.text);
  expect(through.codec).toBe(0x55);
  expect(through.bytes).toEqual(rawBytes);

  const direct = await resolvePath(exchange, root.text, ['b']);
  expect(direct.cid).toBe(raw.text);
  expect(direct.bytes).toEqual(rawBytes);

  const scalar = await resolvePath(exchange, root.text, ['count']);
  expect(scalar.cid).toBe(root.text);
  expect(scalar.bytes).toEqual(rootBytes);

  expect((await resolvePath(exchange, root.text, [])).cid).toBe(root.text);
});

test('serves linked blocks through requestBlock when not local', async () => {
  const { root, rootBytes, raw, rawBytes } = fixture();
  const peer = {
    store: {
      get: (cid: string) => cid === root.text
        ? { bytes: rootBytes, codec: DAG_CBOR_CODEC }
        : undefined,
    },
    requestBlock: async (cid: string): Promise<Uint8Array> => {
      if (cid === raw.text) return rawBytes;
      throw new Error('ipld_block_missing');
    },
  };
  const resolved = await resolvePath(peer, root.text, ['b']);
  expect(resolved.cid).toBe(raw.text);
  expect(resolved.bytes).toEqual(rawBytes);
});

test('rejects invalid paths, excessive depth and missing blocks', async () => {
  const { store, root, exchange } = fixture();
  await expect(resolvePath(exchange, root.text, ['a', '9']))
    .rejects.toThrow('Payload reference is invalid');
  await expect(resolvePath(exchange, root.text, ['a', '-1']))
    .rejects.toThrow('Payload reference is invalid');
  await expect(resolvePath(exchange, root.text, ['missing']))
    .rejects.toThrow('Payload reference is invalid');
  await expect(resolvePath(exchange, root.text, ['count', 'deeper']))
    .rejects.toThrow('Payload reference is invalid');

  await expect(resolvePath(exchange, root.text, Array.from({ length: 65 }, () => 'a')))
    .rejects.toThrow('Payload reference path is too large');
  await expect(resolvePath(exchange, root.text, Array.from({ length: 9 }, () => 'x'.repeat(1_000))))
    .rejects.toThrow('Payload reference path is too large');
  await expect(resolvePath(exchange, root.text, ['a', '1', 'data'], { maxSegments: 2 }))
    .rejects.toThrow('Payload reference path is too large');
  await expect(resolvePath(exchange, root.text, ['a', '1', 'data'], { maxHops: 1 }))
    .rejects.toThrow('Payload reference path is too large');

  const absent = createCid(utf8.encode('absent'));
  const deadRoot = store.put(
    Uint8Array.from(cborMap([['dead', cborLink(absent)]])),
    DAG_CBOR_CODEC,
  );
  await expect(resolvePath(exchange, deadRoot.text, ['dead']))
    .rejects.toThrow('ipld_block_missing');
});
