import { expect, test } from 'bun:test';
import {
  MANIFEST_LIMITS,
  canonicalCid,
  decodeManifestValue,
  encodeDagCbor,
  fromJsonProjection,
  manifestEnvelopeCid,
  manifestRootCid,
  manifestRootLink,
  parseCanonicalJson,
  parseManifestEnvelope,
  parseManifestJson,
  parseManifestRoot,
  validateManifestPair,
  type ManifestRoot,
} from '@dapp-connect/sdk/manifest';

const ABI = 'bafkreigfh5bftxwq437zoshoqnt64ice5gpp746572eyzhlikgiix4or6y';
const CLEAR_SIGNING = 'bafkreihh36vkbxp6eno5ryfllehzab4cwx2yd2jamvb7tlxndyfymlpjmu';
const ICON = 'bafkreidkiazx2z6dzpsm4umknsgiekoirv6lcbyxgeajqd3igintld7pxu';
const LLM = 'bafkreihug3kwrukwi673rkmnj2ari3pi4g5sgvw3x343tjkq3cifkeam7e';
const SAMPLE_ROOT_CID = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
// The task supplied an older vector (bafyreiemhjrp…) that no longer matches the
// documented sample root below.
const OLD_SAMPLE_ROOT_CID = 'bafyreiemhjrp355cjswkc4pvonce5aj2qsnb5sgq55alnh53erlsy42474';

const sampleRoot: ManifestRoot = {
  version: 1,
  origin: 'https://app.wei',
  name: 'Example Wei App',
  description: 'Example ERC-X manifest.',
  methods: ['eth_call', 'eth_sendTransaction', 'personal_sign'],
  icon: { '/': ICON },
  maintainers: [{
    name: 'Example',
    url: 'https://app.wei',
    nostr: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
    nip05: 'dev@example.com',
  }],
  contracts: [{
    chainId: 1,
    address: '0x1111111111111111111111111111111111111111',
    name: 'ExampleToken',
    abi: { '/': ABI },
    clearSigning: { '/': CLEAR_SIGNING },
  }],
  links: { website: 'https://app.wei', docs: 'https://docs.example' },
  llm: { '/': LLM },
  blocks: {
    [ABI]: { size: 185, mediaType: 'application/json', description: 'ERC-20 ABI' },
    [CLEAR_SIGNING]: { size: 373, mediaType: 'application/json', description: 'ERC-7730 descriptor' },
    [ICON]: { size: 113, mediaType: 'image/svg+xml', description: 'Icon' },
    [LLM]: { size: 44, mediaType: 'text/markdown', description: 'LLM context' },
  },
  updatedAt: 1_793_600_000,
};

const sampleEnvelope = {
  version: 1 as const,
  root: { '/': SAMPLE_ROOT_CID },
  signatures: [{
    type: 'nostr' as const,
    signer: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
    signature: '62a2ae704e3a7b2f6d85972571ee89432fd14226d1781dff4668739b8f2b3d80d93b054378a85372f003f22e72484077792cb2e4b1ec6206ed8e36c4303c74a6',
  }],
};

test('documented sample root CID is reproducible', () => {
  expect(manifestRootCid(sampleRoot)).toBe(SAMPLE_ROOT_CID);
  expect(manifestRootCid(parseManifestRoot(sampleRoot))).toBe(SAMPLE_ROOT_CID);
  expect(SAMPLE_ROOT_CID).not.toBe(OLD_SAMPLE_ROOT_CID);
  expect(decodeManifestValue(encodeDagCbor(sampleRoot))).toEqual(sampleRoot);
});

test('envelope, root, and JSON wrapper validate and bind the root CID', () => {
  const envelope = parseManifestEnvelope(sampleEnvelope);
  expect(envelope.root['/']).toBe(SAMPLE_ROOT_CID);
  expect(validateManifestPair(sampleEnvelope, sampleRoot)).toEqual({
    envelope,
    root: parseManifestRoot(sampleRoot),
  });
  expect(parseManifestJson({ envelope: sampleEnvelope, root: sampleRoot }).root.name)
    .toBe('Example Wei App');
  expect(parseManifestJson(JSON.stringify({ envelope: sampleEnvelope, root: sampleRoot })).root.name)
    .toBe('Example Wei App');
  expect(manifestEnvelopeCid(envelope)).toMatch(/^bafyrei/);
  expect(() => validateManifestPair({ version: 1, root: { '/': ICON } }, sampleRoot))
    .toThrow('does not match');
  expect(() => parseManifestJson({ envelope: sampleEnvelope, root: sampleRoot, extra: 1 }))
    .toThrow('Manifest JSON is invalid');
});

test('unknown members are preserved and included in the root CID', () => {
  const extended = {
    ...sampleRoot,
    extension: { enabled: true, nested: [1, null, 'x'] },
    maintainers: [{ ...sampleRoot.maintainers![0]!, extra: 'kept' }],
  };
  const parsed = parseManifestRoot(extended);
  expect(parsed.extension).toEqual({ enabled: true, nested: [1, null, 'x'] });
  expect(parsed.maintainers?.[0]?.extra).toBe('kept');
  const cid = manifestRootCid(parsed);
  expect(cid).not.toBe(SAMPLE_ROOT_CID);
  expect(() => parseManifestJson({ envelope: { version: 1, root: { '/': SAMPLE_ROOT_CID } }, root: extended }))
    .toThrow('does not match');
  expect(parseManifestJson({
    envelope: { version: 1, root: manifestRootLink(parsed) },
    root: extended,
  }).root.extension).toEqual({ enabled: true, nested: [1, null, 'x'] });
});

test('contract standards are bounded declarations included in the root CID', () => {
  const contract = sampleRoot.contracts![0]!;
  const withStandards = { ...sampleRoot, contracts: [{ ...contract, standards: ['erc20', 'erc165', 'eip2612'] }] };
  // Canonical bytewise ordering is required, not numeric ERC ordering.
  expect(() => parseManifestRoot(withStandards)).toThrow('sorted');
  const parsed = parseManifestRoot({ ...sampleRoot,
    contracts: [{ ...contract, standards: ['eip2612', 'erc165', 'erc20'] }],
  });
  expect(parsed.contracts![0]!.standards).toEqual(['eip2612', 'erc165', 'erc20']);
  expect(manifestRootCid(parsed)).not.toBe(SAMPLE_ROOT_CID);
  for (const standards of [['erc20', 'erc20'], ['ERC20'], ['erc0'], ['erc20 ', 'erc721'],
    Array(17).fill('erc20'), 'erc20', [0]]) {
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

test('byte strings round-trip through canonical DAG-JSON without Buffer', () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 255]);
  const projected = decodeManifestValue(encodeDagCbor(bytes)) as { '/': { bytes: string } };
  expect(projected).toEqual({ '/': { bytes: 'AAEC+v8=' } });
  expect(fromJsonProjection(projected)).toEqual(bytes);
  expect(() => fromJsonProjection({ '/': { bytes: 'AAEC+v8' } })).toThrow('bytes');
});

test('duplicate keys, floats, undefined, and non-DAG values are rejected', () => {
  expect(() => parseCanonicalJson('{"a":1,"a":2}')).toThrow('duplicate keys');
  expect(() => parseCanonicalJson('{"a":1.5}')).toThrow('floats');
  expect(() => parseCanonicalJson('{"a":1e3}')).toThrow('floats');
  expect(() => parseCanonicalJson('{"a":9007199254740992}')).toThrow('not safe');
  expect(() => parseCanonicalJson('{"a":}')).toThrow();
  expect(() => encodeDagCbor({ a: 1.5 })).toThrow('floats');
  expect(() => encodeDagCbor({ a: undefined })).toThrow('undefined');
  expect(() => encodeDagCbor({ a: () => 1 })).toThrow('not supported');
  expect(() => encodeDagCbor({ a: new Date() })).toThrow('not supported');
  expect(() => parseCanonicalJson('{"a":{"b":1.25}}')).toThrow('floats');
});

test('JSON strings with lone surrogates are rejected', () => {
  expect(() => parseCanonicalJson('{"a":"\\ud800"}')).toThrow('string');
  expect(() => parseCanonicalJson('{"a":"x\\udfff"}')).toThrow('string');
  expect(() => parseCanonicalJson('{"a":"\\ud800\\ud800"}')).toThrow('string');
  expect(() => parseCanonicalJson('{"\\udc00":1}')).toThrow('string');
  // Paired surrogates stay valid.
  expect(parseCanonicalJson('{"a":"\\ud83d\\ude00"}')).toEqual({ a: '\ud83d\ude00' });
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
    maintainers: Array(17).fill({ name: 'a' }),
  })).toThrow('too many');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    maintainers: [{}],
  })).toThrow('empty');
  expect(() => parseManifestRoot({
    version: 1,
    name: 'x',
    updatedAt: 0,
    maintainers: [{ nostr: 'E493DBF1C10D80F3581E4904930B1404CC6C13900EE0758474FA94ABE8C4CD13' }],
  })).toThrow('nostr');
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
    origin: 'https://app.wei/',
  })).toThrow('origin');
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
    signatures: [{ type: 'ethereum', signer: '0x1111111111111111111111111111111111111111', signature: '0x12', chainId: 0 }],
  })).toThrow('signature');
  expect(parseManifestEnvelope({
    version: 1,
    root: { '/': SAMPLE_ROOT_CID },
    signatures: [{ type: 'ethereum', signer: '0x1111111111111111111111111111111111111111', signature: '0x12' }],
  }).signatures?.[0]?.type).toBe('ethereum');
});
