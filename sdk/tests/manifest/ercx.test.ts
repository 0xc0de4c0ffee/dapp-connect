import { expect, test } from 'bun:test';
import {
  DAG_CBOR_CODEC, DAG_PB_CODEC, RAW_CODEC,
  cidBase32, createCid,
} from '@dapp-connect/sdk/ipld';
import {
  MANIFEST_LIMITS,
  canonicalCid,
  decodeManifestValue,
  encodeDagCbor,
  manifestEnvelopeCid,
  manifestRootCid,
  parseManifestEnvelope,
  parseManifestRoot,
  type ManifestRoot,
} from '@dapp-connect/sdk/manifest';

const ABI = 'bafkreigfh5bftxwq437zoshoqnt64ice5gpp746572eyzhlikgiix4or6y';
const CLEAR_SIGNING = 'bafkreihh36vkbxp6eno5ryfllehzab4cwx2yd2jamvb7tlxndyfymlpjmu';
const ICON = 'bafkreidkiazx2z6dzpsm4umknsgiekoirv6lcbyxgeajqd3igintld7pxu';
const AGENTS = 'bafkreihug3kwrukwi673rkmnj2ari3pi4g5sgvw3x343tjkq3cifkeam7e';
const SAMPLE_ROOT_CID = 'bafyreiaj3a7g4vkec4aj3icdbkejz7zgal5pteyckgfamsekbaanzmyyly';
// The task supplied an older vector (bafyreiemhjrp…) that no longer matches the
// documented sample root below.
const OLD_SAMPLE_ROOT_CID = 'bafyreiemhjrp355cjswkc4pvonce5aj2qsnb5sgq55alnh53erlsy42474';

const sampleRoot: ManifestRoot = {
  version: 1,
  name: 'Example Wei App',
  description: 'Example ERC-X manifest.',
  methods: ['eth_call', 'eth_sendTransaction', 'personal_sign'],
  icon: { '/': ICON },
  maintainers: ['Example'],
  contracts: [{
    chainId: 1,
    address: '0x1111111111111111111111111111111111111111',
    name: 'ExampleToken',
    abi: { '/': ABI },
    clearSigning: { '/': CLEAR_SIGNING },
  }],
  agents: { '/': AGENTS },
  blocks: {
    [ABI]: { size: 185, mediaType: 'application/json', description: 'ERC-20 ABI' },
    [CLEAR_SIGNING]: { size: 373, mediaType: 'application/json', description: 'ERC-7730 descriptor' },
    [ICON]: { size: 113, mediaType: 'image/svg+xml', description: 'Icon' },
    [AGENTS]: { size: 44, mediaType: 'text/markdown', description: 'Agent context' },
  },
  updatedAt: 1_793_600_000,
};

const sampleEnvelope = {
  version: 1 as const,
  root: { '/': SAMPLE_ROOT_CID },
  signatures: [{
    signer: 'nostr:1237:e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
    signature: '62a2ae704e3a7b2f6d85972571ee89432fd14226d1781dff4668739b8f2b3d80d93b054378a85372f003f22e72484077792cb2e4b1ec6206ed8e36c4303c74a6',
  }],
};

test('documented sample root CID is reproducible', () => {
  expect(manifestRootCid(sampleRoot)).toBe(SAMPLE_ROOT_CID);
  expect(manifestRootCid(parseManifestRoot(sampleRoot))).toBe(SAMPLE_ROOT_CID);
  expect(SAMPLE_ROOT_CID).not.toBe(OLD_SAMPLE_ROOT_CID);
  expect(decodeManifestValue(encodeDagCbor(sampleRoot))).toEqual(sampleRoot);
});

test('envelope and root expose a separately verifiable root CID', () => {
  const envelope = parseManifestEnvelope(sampleEnvelope);
  expect(envelope.root['/']).toBe(SAMPLE_ROOT_CID);
  expect(manifestRootCid(parseManifestRoot(sampleRoot))).toBe(envelope.root['/']);
  expect(manifestEnvelopeCid(envelope)).toMatch(/^bafyrei/);
});

test('unknown members are preserved and included in the root CID', () => {
  const extended = {
    ...sampleRoot,
    extension: { enabled: true, nested: [1, null, 'x'] },
  };
  const parsed = parseManifestRoot(extended);
  expect(parsed.extension).toEqual({ enabled: true, nested: [1, null, 'x'] });
  const cid = manifestRootCid(parsed);
  expect(cid).not.toBe(SAMPLE_ROOT_CID);
});

test('contract standards are sorted ERC numbers included in the root CID', () => {
  const contract = sampleRoot.contracts![0]!;
  expect(() => parseManifestRoot({ ...sampleRoot,
    contracts: [{ ...contract, standards: [163, 20] }],
  })).toThrow('sorted');
  const parsed = parseManifestRoot({ ...sampleRoot,
    contracts: [{ ...contract, standards: [20, 163] }],
  });
  expect(parsed.contracts![0]!.standards).toEqual([20, 163]);
  expect(manifestRootCid(parsed)).not.toBe(SAMPLE_ROOT_CID);
  for (const standards of [[20, 20], [0], ['20'], [20.5], Array(17).fill(20), 20]) {
    expect(() => parseManifestRoot({ ...sampleRoot, contracts: [{ ...contract, standards }] }))
      .toThrow('standards');
  }
});

test('links use tag 42 and reject non-canonical forms', () => {
  const bytes = encodeDagCbor({ '/': ICON });
  expect([...bytes.subarray(0, 5)]).toEqual([0xd8, 0x2a, 0x58, 0x25, 0x00]);
  expect(decodeManifestValue(bytes)).toEqual({ '/': ICON });
  expect(canonicalCid(ICON)).toBe(ICON);
  expect(() => encodeDagCbor({ '/': `k2cwue9rqdypmt3thjky14z1tk9fi9f0o5w7b3ofitdewlcf87lismqs` }))
    .toThrow('not canonical');
  expect(() => encodeDagCbor({ '/': ICON, extra: 1 })).toThrow('not canonical');
  expect(() => canonicalCid(`${ICON.slice(0, -1)}r`)).toThrow('Manifest CID');
});

test('manifest values are JSON-schema objects with embedded CBOR links', () => {
  expect(decodeManifestValue(encodeDagCbor(sampleRoot))).toEqual(sampleRoot);
  const linked = encodeDagCbor({ icon: { '/': ICON }, nested: [1, 'x'] });
  expect(decodeManifestValue(linked)).toEqual({ icon: { '/': ICON }, nested: [1, 'x'] });
  expect(() => decodeManifestValue(encodeDagCbor({ raw: new Uint8Array([1, 2]) })))
    .toThrow('bytes');
  expect(() => decodeManifestValue(encodeDagCbor({ n: 9007199254740992n })))
    .toThrow('safe');
});

test('floats, undefined, and non-DAG values are rejected by the CBOR encoder', () => {
  expect(() => encodeDagCbor({ a: 1.5 })).toThrow('floats');
  expect(() => encodeDagCbor({ a: undefined })).toThrow('undefined');
  expect(() => encodeDagCbor({ a: () => 1 })).toThrow('not supported');
  expect(() => encodeDagCbor({ a: new Date() })).toThrow('not supported');
});

test('model bounds and field conditions are enforced', () => {
  expect(() => parseManifestRoot({ version: 2, name: 'x', updatedAt: 0 })).toThrow('version');
  expect(() => parseManifestRoot({ version: 1, name: '', updatedAt: 0 })).toThrow('name');
  expect(() => parseManifestRoot({ version: 1, name: 'x'.repeat(MANIFEST_LIMITS.nameBytes + 1), updatedAt: 0 }))
    .toThrow('name');
  expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: -1 })).toThrow('updatedAt');
  expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 1.5 })).toThrow('updatedAt');
  expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 0, methods: ['b', 'a'] }))
    .toThrow('sorted');
  expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 0, methods: ['a', 'a'] }))
    .toThrow('sorted');
  expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 0, methods: Array(65).fill('a') }))
    .toThrow('methods');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    maintainers: Array(17).fill('a'),
  })).toThrow('too many');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    contracts: [{
      chainId: 0,
      address: '0x1111111111111111111111111111111111111111',
      abi: { '/': ABI },
    }],
  })).toThrow('chainId');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    contracts: [
      { chainId: 1, address: '0x1111111111111111111111111111111111111111', abi: { '/': ABI } },
      { chainId: 1, address: '0x1111111111111111111111111111111111111111', abi: { '/': ABI } },
    ],
  })).toThrow('duplicated');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    icon: { '/': ICON },
  })).toThrow('blocks are required');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    icon: { '/': ICON },
    blocks: { [ICON]: { size: 1, mediaType: 'text/plain' } },
  })).toThrow('icon block');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    icon: { '/': ICON },
    blocks: { [ABI]: { size: 1, mediaType: 'image/png' } },
  })).toThrow('icon block');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    blocks: { 'not-a-cid': { size: 1, mediaType: 'text/plain' } },
  })).toThrow('CID');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    description: 'x'.repeat(MANIFEST_LIMITS.descriptionBytes + 1),
  })).toThrow('description');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    maintainers: [{ name: 'legacy' }],
  })).toThrow('maintainer');
});

test('envelope signatures are bounded and closed', () => {
  expect(() => parseManifestEnvelope({ version: 1, root: { '/': SAMPLE_ROOT_CID }, signatures: [] }))
    .toThrow('signatures');
  expect(() => parseManifestEnvelope({
    version: 1,
    root: { '/': SAMPLE_ROOT_CID },
    signatures: Array(17).fill(sampleEnvelope.signatures[0]),
  })).toThrow('signatures');
  expect(() => parseManifestEnvelope({
    version: 1,
    root: { '/': SAMPLE_ROOT_CID },
    signatures: [{ ...sampleEnvelope.signatures[0], chainId: 1 }],
  })).toThrow('signature');
  expect(() => parseManifestEnvelope({
    version: 1,
    root: { '/': SAMPLE_ROOT_CID },
    signatures: [{ signer: 'eip155:0:0x1111111111111111111111111111111111111111', signature: '0x12' }],
  })).toThrow('signature');
  expect(parseManifestEnvelope({
    version: 1,
    root: { '/': SAMPLE_ROOT_CID },
    signatures: [{ signer: 'eip155:1:0x1111111111111111111111111111111111111111', signature: '0x12' }],
  }).signatures?.[0]?.signer).toBe('eip155:1:0x1111111111111111111111111111111111111111');
});

test('documented minimal root test case is reproducible', () => {
  expect(manifestRootCid({ version: 1, name: 'Example', updatedAt: 0 }))
    .toBe('bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrditxatxk6hki');
});

test('ABI and descriptor leaves accept JSON and DAG-CBOR media types', () => {
  for (const mediaType of [
    'application/json',
    'application/vnd.ipld.dag-cbor',
  ]) {
    const parsed = parseManifestRoot({
      version: 1,
      name: 'Example',
      updatedAt: 0,
      contracts: [{
        chainId: 1,
        address: '0x1111111111111111111111111111111111111111',
        abi: { '/': ABI },
      }],
      blocks: { [ABI]: { size: 1, mediaType } },
    });
    expect(parsed.contracts?.[0]?.abi['/']).toBe(ABI);
  }
});

test('block names are optional single presentation segments', () => {
  const parse = (name: unknown) => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    icon: { '/': ICON },
    blocks: { [ICON]: { size: 1, mediaType: 'image/svg+xml', name } },
  });
  expect(parse('icon.svg').blocks?.[ICON]?.name).toBe('icon.svg');
  for (const bad of ['', 'a/b', '..', '.', 'x'.repeat(129)]) {
    expect(() => parse(bad)).toThrow('name');
  }
  expect(parse(undefined).blocks?.[ICON]?.name).toBeUndefined();
});

test('standards are sorted ERC numbers', () => {
  const contract = (standards: unknown) => ({
    version: 1,
    name: 'x',
    updatedAt: 0,
    contracts: [{
      chainId: 1,
      address: '0x1111111111111111111111111111111111111111',
      standards,
      abi: { '/': ABI },
    }],
    blocks: { [ABI]: { size: 185, mediaType: 'application/json' } },
  });
  expect(parseManifestRoot(contract([20, 163])).contracts?.[0]?.standards).toEqual([20, 163]);
  for (const bad of [[163, 20], [20, 20], [0], ['20'], [20.5]]) {
    expect(() => parseManifestRoot(contract(bad))).toThrow('standards');
  }
});

test('draft id and opaque maintainer strings parse; structured entries are rejected', () => {
  const draft = {
    version: 1,
    name: 'x',
    updatedAt: 0,
    id: 'example.org',
    maintainers: ['nostr:1237:abcd', 'publisher'],
  };
  const parsed = parseManifestRoot(draft);
  expect(parsed.id).toBe('example.org');
  expect(parsed.maintainers).toEqual(['nostr:1237:abcd', 'publisher']);
  // `id` participates in the exact-byte root CID.
  expect(manifestRootCid(parsed)).not.toBe(
    manifestRootCid(parseManifestRoot({ ...draft, id: 'other.org' })),
  );
  expect(() => parseManifestRoot({
    ...draft,
    maintainers: ['publisher', { name: 'Example' }],
  })).toThrow('maintainer');
});

test('draft id and maintainer strings enforce byte bounds', () => {
  for (const id of ['', 42, 'x'.repeat(256), 'é'.repeat(128)]) {
    expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 0, id }))
      .toThrow('id');
  }
  for (const maintainers of [
    [''],
    ['x'.repeat(256)],
    ['é'.repeat(128)],
    [42],
    [{ foo: 'x' }],
    Array(17).fill('a'),
  ]) {
    expect(() => parseManifestRoot({ version: 1, name: 'x', updatedAt: 0, maintainers }))
      .toThrow('maintainer');
  }
});
test('manifest leaf codec must match the declared media type', () => {
  const leafBytes = new TextEncoder().encode('leaf');
  const leafCid = (codec: number) => cidBase32(createCid(leafBytes, codec));
  const abiRoot = (cid: string, mediaType: string): unknown => ({
    version: 1, name: 'Example', updatedAt: 0,
    contracts: [{
      chainId: 1,
      address: '0x1111111111111111111111111111111111111111',
      abi: { '/': cid },
    }],
    blocks: { [cid]: { size: leafBytes.length, mediaType } },
  });
  const iconRoot = (cid: string, mediaType: string): unknown => ({
    version: 1, name: 'Example', updatedAt: 0,
    icon: { '/': cid },
    blocks: { [cid]: { size: leafBytes.length, mediaType } },
  });

  // Opaque JSON is a raw leaf with application/json, not a `json` codec leaf.
  expect(() => parseManifestRoot(abiRoot(
    leafCid(RAW_CODEC), 'application/json'))).not.toThrow();
  expect(() => parseManifestRoot(abiRoot(
    leafCid(DAG_CBOR_CODEC), 'application/vnd.ipld.dag-cbor'))).not.toThrow();
  // raw leaves stay opaque; dag-pb/UnixFS and other codecs are outside v1.
  expect(() => parseManifestRoot(iconRoot(
    leafCid(RAW_CODEC), 'image/png'))).not.toThrow();
  expect(() => parseManifestRoot(iconRoot(
    leafCid(DAG_PB_CODEC), 'image/png'))).toThrow('unsupported');
  expect(() => parseManifestRoot(abiRoot(
    leafCid(0x0200), 'application/json'))).toThrow('unsupported');

  expect(() => parseManifestRoot(abiRoot(
    leafCid(DAG_CBOR_CODEC), 'application/json'))).toThrow('do not match');
  expect(() => parseManifestRoot(iconRoot(
    leafCid(DAG_CBOR_CODEC), 'image/png'))).toThrow('do not match');
  expect(() => parseManifestRoot(iconRoot(
    leafCid(0x0202), 'image/png'))).toThrow('unsupported');
});


test('unreferenced block declarations and invalid extensions are rejected', () => {
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    icon: { '/': ICON },
    blocks: {
      [ICON]: { size: 1, mediaType: 'image/svg+xml' },
      [ABI]: { size: 1, mediaType: 'application/json' },
    },
  })).toThrow('unreferenced');
  expect(() => parseManifestRoot({
    version: 1, name: 'x', updatedAt: 0, extension: 1.5,
  })).toThrow();
});
