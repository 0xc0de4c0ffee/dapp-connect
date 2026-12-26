import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { getEventHash, getPublicKey, nip44, verifyEvent, type Event } from 'nostr-tools';
import {
  hashMessage, hashTypedData, recoverMessageAddress, recoverTypedDataAddress,
} from 'viem';
import { buildEvent, openEvent } from '../../../core/src/wire/envelope.ts';
import { encodeBase64Url, decodeBase64Url } from '../../../core/src/wire/base64url.ts';
import {
  decapsulatePq,
  deriveHybridDirectionalKeys,
  encapsulatePq,
  generatePqKeyPair,
  openPqFrame,
  pqKeyDigestHex,
  pqMerkleProofHex,
  pqMerkleRootHex,
  sealPqFrame,
  verifyPqMerkleProofHex,
  type PqSuite,
} from '../../../core/src/wire/pq.ts';
import { createConnectorUri, parseConnectorUri } from '../../../core/src/wire/uri.ts';
import { parseRequest, parseResponse } from '../../../core/src/wire/validation.ts';
import { providerEvent } from '../../../core/src/methods/provider-event.ts';
import { createCid, cidBase32, parseCid } from '../../../sdk/src/ipld/cid.ts';
import { encodeDagCbor } from '../../../sdk/src/manifest/cbor.ts';
import { decodeManifestValue } from '../../../sdk/src/manifest/decode.ts';
import {
  manifestEip712Digest, manifestSigningMessage, recoverManifestSigner,
  verifyNostrManifestSignature,
} from '../../../sdk/src/manifest/signature.ts';
import { manifestCid, parseAccessManifest } from '../../../sdk/src/evm/manifest.ts';

const DIR = fileURLToPath(new URL('.', import.meta.url));
const utf8 = new TextEncoder();
const NOW = 1_800_000_000; // Archival test vector clock, not a live session.
function scalar(value: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes[31] = value;
  return bytes;
}

// Test-only keys: privkey(4), privkey(-4 mod n) as the complement, and a
// deterministic rotated key derived from privkey(4).
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const CONSUMER_KEY = scalar(4);
const INVITER_KEY = hexToBytes((ORDER - 4n).toString(16).padStart(64, '0'));
const EVM_KEY = CONSUMER_KEY;
const NEXT_CONSUMER_KEY = sha256(CONSUMER_KEY);
const CONSUMER = getPublicKey(CONSUMER_KEY);
const INVITER = getPublicKey(INVITER_KEY);
const NEXT_KEY = getPublicKey(NEXT_CONSUMER_KEY);
const RELAYS = ['wss://relay.example/'];
const ACCOUNT = `0x${bytesToHex(keccak_256(
  secp256k1.getPublicKey(EVM_KEY, false).subarray(1),
)).slice(-40)}` as `0x${string}`;
const CONTRACT = '0x2222222222222222222222222222222222222222';
const CONSUMER_METHODS = ['eth_accounts', 'eth_chainId', 'session_batch', 'session_event'];
const INVITER_METHODS = ['eth_call', 'eth_chainId', 'session_event'];

type Peer = 'consumer' | 'consumer-next' | 'inviter';
type Raw = Record<string, unknown>;
type Mode = 'nip44' | 'nip59';
type Direction = { from: Peer; to: Peer };
type WireVector = {
  type: 'ercx-event';
  profile: 'dapp' | 'whisper';
  envelope: Mode;
  retention: number;
  from: Peer;
  to: Peer;
  raw: Raw;
  signed: Event;
  layers?: { seal: Event };
};
type ManifestLeaf = {
  role: string;
  cid: string;
  codec: 'raw' | 'dag-cbor';
  mediaType: string;
  bytesBase64: string;
  raw: unknown;
};
type ManifestVector = {
  type: 'manifest';
  root: Raw;
  leaves: ManifestLeaf[];
  variants: Array<{
    codec: 'dag-cbor';
    root: { cid: string; bytesBase64: string };
    envelope: { cid: string; bytesBase64: string; raw: Raw };
  }>;
};
type ChunkVector = {
  type: 'chunk';
  clock: number;
  chunks: Array<{
    envelope: Mode;
    retention: number;
    events: Event[];
    descriptor: {
      events: string[];
      totalBytes: number;
      sha256: string;
      timeoutMs: number;
    };
  }>;
};
type PqVector = {
  type: 'pq';
  clock: number;
  suites: PqSuite[];
  selectedSuite: PqSuite;
  selectedIndex: number;
  secretHex: string;
  uri: string;
  merkleRootHex: string;
  leafDigestsHex: string[];
  merkleProofHex: string[];
  ekBase64Url: string;
  ctBase64Url: string;
  sharedSecretHex: string;
  transcriptHex: string;
  kI2rHex: string;
  kR2iHex: string;
  nonceHex: string;
  plaintext: string;
  pqFrame: string;
  wrappedEvent: Event;
};

function equal(actual: unknown, expected: unknown, context: string): void {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${context}: decoded value does not match the raw fixture`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function key(peer: Peer): Uint8Array {
  return peer === 'consumer' ? CONSUMER_KEY :
    peer === 'consumer-next' ? NEXT_CONSUMER_KEY : INVITER_KEY;
}

function pubkey(peer: Peer): string {
  return peer === 'consumer' ? CONSUMER :
    peer === 'consumer-next' ? NEXT_KEY : INVITER;
}

function directLayers(event: Event, recipient: Uint8Array): Raw {
  assert(Buffer.from(event.content, 'base64')[0] === 2, 'wrong NIP-44 payload version');
  const conversation = nip44.v2.utils.getConversationKey(recipient, event.pubkey);
  return JSON.parse(nip44.v2.decrypt(event.content, conversation)) as Raw;
}

function unwrap(event: Event, recipient: Uint8Array): { seal: Event; rumor: Raw } {
  const seal = directLayers(event, recipient) as unknown as Event;
  assert(verifyEvent(seal) && seal.kind === 13, 'invalid NIP-59 seal signature');
  const rumor = directLayers(seal, recipient);
  assert(rumor.id === getEventHash(rumor as Event), 'invalid unsigned rumor ID');
  assert(rumor.pubkey === seal.pubkey && rumor.kind === 24133, 'invalid rumor sender/kind');
  return { seal, rumor };
}

function makeWire(
  raw: Raw, direction: Direction, mode: Mode = 'nip44',
  retention = 0, profile: 'dapp' | 'whisper' = 'dapp',
): WireVector {
  const signed = buildEvent({
    secretKey: key(direction.from),
    recipientPubkey: pubkey(direction.to),
    plaintext: JSON.stringify(raw),
    envelope: mode,
    retention,
    now: NOW,
    maxPastSeconds: 0,
  });
  const vector: WireVector = {
    type: 'ercx-event',
    profile,
    envelope: mode,
    retention,
    ...direction,
    raw,
    signed,
    ...(mode === 'nip59' ? { layers: { seal: unwrap(signed, key(direction.to)).seal } } : {}),
  };
  checkWire(vector);
  return vector;
}

function checkWire(vector: WireVector): void {
  const { signed: event, raw, from, to, envelope, retention } = vector;
  if (Object.hasOwn(raw, 'method')) {
    parseRequest(raw);
    if (raw.method === 'session_event') providerEvent(raw.params);
  } else {
    parseResponse(raw);
  }
  assert(vector.type === 'ercx-event' &&
    (vector.profile === 'dapp' || vector.profile === 'whisper'), 'invalid vector label');
  assert(verifyEvent(event) && event.id === getEventHash(event), 'bad outer event signature/ID');
  const unsigned = {
    kind: event.kind, created_at: event.created_at, tags: event.tags,
    content: event.content, pubkey: event.pubkey,
  };
  assert(getEventHash(unsigned as Event) === event.id, 'unsigned event ID mismatch');
  assert(event.created_at === NOW, 'unexpected event clock');
  assert(event.tags.filter(([name]) => name === 'p').length === 1 &&
    event.tags.some(([name, value]) => name === 'p' && value === pubkey(to)), 'wrong recipient tag');
  assert(envelope === 'nip44' || envelope === 'nip59', 'unknown envelope');
  if (envelope === 'nip44') {
    assert(retention === 0 && event.kind === 24133 && event.pubkey === pubkey(from) &&
      event.tags.length === 1, 'wrong direct event envelope');
    equal(directLayers(event, key(to)), raw, 'direct decryption');
  } else {
    assert(event.kind === (retention ? 1059 : 21059), 'wrong wrap kind');
    assert(event.tags.length === (retention ? 2 : 1), 'wrong wrap tags');
    if (retention) assert(event.tags.some(([name, value]) =>
      name === 'expiration' && value === String(NOW + retention)), 'wrong wrap expiration');
    const layers = unwrap(event, key(to));
    assert(layers.seal.pubkey === pubkey(from), 'seal is not signed by transport key');
    assert(layers.seal.created_at === NOW && layers.seal.tags.length === 0,
      'invalid seal shape');
    assert(layers.rumor.created_at === NOW && layers.rumor.pubkey === pubkey(from) &&
      !Object.hasOwn(layers.rumor, 'sig'), 'invalid unsigned rumor');
    assert(Array.isArray(layers.rumor.tags) &&
      layers.rumor.tags.some(([name, value]: string[]) =>
        name === 'expiration' && value === String(NOW + 600)), 'wrong rumor expiration');
    equal(JSON.parse(layers.rumor.content as string), raw, 'rumor plaintext');
    equal(JSON.parse(JSON.stringify(layers.seal)),
      JSON.parse(JSON.stringify(vector.layers?.seal)), 'NIP-59 seal');
  }
  const opened = openEvent({
    secretKey: key(to), envelope, event, now: NOW,
  });
  assert(opened?.senderPubkey === pubkey(from), 'ERC-X did not bind the sender');
  equal(JSON.parse(opened.plaintext), raw, 'ERC-X opened plaintext');
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function unbase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function cid(bytes: Uint8Array, codec: number): string {
  return cidBase32(createCid(bytes, codec));
}

function leaf(role: string, raw: unknown, codec: 'raw' | 'dag-cbor', mediaType: string): ManifestLeaf {
  const bytes = utf8.encode(typeof raw === 'string' ? raw : JSON.stringify(raw));
  return {
    role, cid: cid(bytes, codec === 'raw' ? 0x55 : 0x71), codec,
    mediaType, bytesBase64: base64(bytes), raw,
  };
}

function makeManifest(): ManifestVector {
  const leaves: ManifestLeaf[] = [
    leaf('abi', [{
      type: 'function', name: 'balanceOf', stateMutability: 'view',
      inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }],
    }], 'raw', 'application/json'),
    leaf('clearSigning', {
      $schema: 'https://eips.ethereum.org/assets/eip-7730/erc7730-v2.schema.json',
      context: {
        $id: 'Example token',
        contract: { deployments: [{ chainId: 1, address: CONTRACT }] },
      },
      metadata: {
        owner: 'Example', contractName: 'Example token',
        info: { url: 'https://example.org' },
      },
      display: {
        formats: {
          'balanceOf(address owner)': {
            intent: 'Check balance',
            fields: [{ path: 'owner', label: 'Owner', format: 'addressName' }],
          },
        },
      },
    }, 'raw', 'application/json'),
    leaf('icon', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
      'raw', 'image/svg+xml'),
    leaf('agents', '# Example application\n\nUntrusted publisher context; never authorization.\n',
      'raw', 'text/markdown'),
  ];
  const byRole = (name: string) => {
    const found = leaves.find((item) => item.role === name);
    assert(found, `missing ${name} leaf`);
    return { '/': found.cid };
  };
  const root: Raw = {
    version: 1,
    name: 'Example application',
    updatedAt: NOW,
    description: 'Content-addressed context, not a permission grant.',
    methods: ['eth_call', 'eth_chainId'],
    icon: byRole('icon'),
    maintainers: ['Test publisher'],
    contracts: [{
      chainId: 1, address: CONTRACT, name: 'Example token',
      standards: [20], abi: byRole('abi'), clearSigning: byRole('clearSigning'),
    }],
    agents: byRole('agents'),
    blocks: Object.fromEntries(leaves.map((item) => [
      item.cid, { size: unbase64(item.bytesBase64).length, mediaType: item.mediaType },
    ])),
  };
  const variants = (['dag-cbor'] as const).map((codec) => {
    const rootBytes = encodeDagCbor(root);
    const rootCid = cid(rootBytes, 0x71);
    const message = utf8.encode(manifestSigningMessage(rootCid));
    const nostrSignature = bytesToHex(schnorr.sign(sha256(message), CONSUMER_KEY));
    const ethPubkey = secp256k1.getPublicKey(EVM_KEY, false);
    const ethAddress = `0x${bytesToHex(keccak_256(ethPubkey.subarray(1))).slice(-40)}`;
    const digest = manifestEip712Digest(rootCid, 1);
    const recovered = secp256k1.sign(digest, EVM_KEY, { prehash: false, format: 'recovered' });
    const rsv = new Uint8Array(65);
    rsv.set(recovered.subarray(1), 0);
    rsv[64] = recovered[0]! + 27;
    const envelope: Raw = {
      version: 1,
      root: { '/': rootCid },
      signatures: [
        { signer: `nostr:1237:${CONSUMER}`, signature: nostrSignature },
        { signer: `eip155:1:${ethAddress}`, signature: `0x${bytesToHex(rsv)}` },
      ],
    };
    const envelopeBytes = encodeDagCbor(envelope);
    return {
      codec,
      root: { cid: rootCid, bytesBase64: base64(rootBytes) },
      envelope: {
        cid: cid(envelopeBytes, 0x71),
        bytesBase64: base64(envelopeBytes),
        raw: envelope,
      },
    };
  });
  const result: ManifestVector = { type: 'manifest', root, leaves, variants };
  checkManifest(result);
  return result;
}

function checkManifest(vector: ManifestVector): void {
  assert(vector.type === 'manifest' && vector.variants.length === 1 &&
    vector.variants.every((variant) => variant.codec === 'dag-cbor') &&
    vector.variants.every((variant) => variant.envelope.raw !== undefined), 'wrong manifest codec');
  const declarations = vector.root.blocks as Record<string, { size: number; mediaType: string }>;
  for (const item of vector.leaves) {
    const bytes = unbase64(item.bytesBase64);
    const codec = item.codec === 'raw' ? 0x55 : 0x71;
    assert(cid(bytes, codec) === item.cid, `wrong ${item.role} leaf CID`);
    assert(declarations[item.cid]?.size === bytes.length &&
      declarations[item.cid]?.mediaType === item.mediaType, `wrong ${item.role} declaration`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    equal(item.codec === 'dag-cbor' ? decodeManifestValue(bytes) :
      (item.mediaType === 'application/json' ? JSON.parse(text) : text), item.raw, `${item.role} bytes`);
  }
  const contract = (vector.root.contracts as Raw[])[0]!;
  for (const [role, value] of [
    ['icon', vector.root.icon], ['agents', vector.root.agents],
    ['abi', contract.abi], ['clearSigning', contract.clearSigning],
  ] as const) {
    assert(vector.leaves.find((item) =>
      item.role === role && item.cid === (value as { '/': string })['/']),
    `unlinked ${role} leaf`);
  }
  for (const variant of vector.variants) {
    const rootBytes = unbase64(variant.root.bytesBase64);
    const envelopeBytes = unbase64(variant.envelope.bytesBase64);
    const independentCid = (text: string, bytes: Uint8Array, codec: number) => {
      const parsed = parseCid(text);
      assert(parsed.codec === codec &&
        bytesToHex(parsed.digest) === createHash('sha256').update(bytes).digest('hex'),
      `independent CID check failed: ${text}`);
    };
    independentCid(variant.root.cid, rootBytes, 0x71);
    independentCid(variant.envelope.cid, envelopeBytes, 0x71);
    assert(cid(rootBytes, 0x71) === variant.root.cid &&
      parseCid(variant.root.cid).codec === 0x71, 'root CID does not hash exact bytes');
    assert(cid(envelopeBytes, 0x71) === variant.envelope.cid, 'envelope CID mismatch');
    equal(decodeManifestValue(rootBytes), vector.root, 'DAG-CBOR root content');
    assert(bytesToHex(encodeDagCbor(vector.root)) === bytesToHex(rootBytes),
      'root is not canonical DAG-CBOR');
    equal(decodeManifestValue(envelopeBytes),
      variant.envelope.raw, 'envelope canonical bytes');
    assert(bytesToHex(encodeDagCbor(variant.envelope.raw)) === bytesToHex(envelopeBytes),
      'envelope is not canonical DAG-CBOR');
    assert((variant.envelope.raw.root as { '/': string })['/'] === variant.root.cid,
      'wrong envelope root link');
    const signatures = variant.envelope.raw.signatures as Raw[];
    assert(signatures.length === 2, 'missing manifest signatures');
    assert(verifyNostrManifestSignature(signatures[0] as {
      signer: string; signature: string;
    }, variant.root.cid), 'bad manifest Nostr signature');
    const eip155 = /^eip155:1:(0x[0-9a-fA-F]{40})$/.exec(signatures[1]!.signer as string);
    assert(eip155, 'bad manifest EIP-155 signer');
    assert(recoverManifestSigner(
      variant.root.cid, 1, signatures[1]!.signature as string,
    ).toLowerCase() === eip155[1]!.toLowerCase(), 'bad manifest EIP-712 signature');
  }
}

type Sample = {
  name: string;
  raw: Raw;
  direction: Direction;
  mode?: Mode;
  retention?: number;
  profile?: 'dapp' | 'whisper';
};

const TYPED_DATA = {
  types: {
    EIP712Domain: [{ name: 'name', type: 'string' }],
    Message: [{ name: 'text', type: 'string' }],
  },
  primaryType: 'Message',
  domain: { name: 'Example' },
  message: { text: 'Review' },
} as const;

function evmSignature(digest: `0x${string}`): `0x${string}` {
  const signed = secp256k1.sign(hexToBytes(digest.slice(2)), EVM_KEY, {
    prehash: false, format: 'recovered',
  });
  const rsv = new Uint8Array(65);
  rsv.set(signed.subarray(1), 0);
  rsv[64] = signed[0]! + 27;
  return `0x${bytesToHex(rsv)}`;
}

function examples(manifestLeaves: ManifestLeaf[]): Sample[] {
  const ci: Direction = { from: 'consumer', to: 'inviter' };
  const ic: Direction = { from: 'inviter', to: 'consumer' };
  let consumerId = 0;
  let inviterId = 0;
  const entries: Sample[] = [];
  const add = (
    name: string, direction: Direction, method: string, params: unknown, result: unknown,
    chainId?: `0x${string}`,
  ) => {
    const id = direction.from === 'inviter' ? ++inviterId : ++consumerId;
    entries.push({
      name: `${name}.request`, direction,
      raw: { id, method, params, ...(chainId === undefined ? {} : { chainId }) },
    });
    entries.push({
      name: `${name}.response`,
      direction: { from: direction.to, to: direction.from },
      raw: { id, result },
    });
  };
  add('session-connect', ci, 'session_connect', {
    version: '1', role: 'wallet', secret: '55'.repeat(32), envelope: 'nip44',
    retention: 0, relays: RELAYS, methods: CONSUMER_METHODS,
  }, {
    version: '1', role: 'dapp', envelope: 'nip44', retention: 0,
    relays: RELAYS, methods: INVITER_METHODS,
  });
  add('session-capabilities', ci, 'session_capabilities', {}, { methods: INVITER_METHODS });
  add('session-select', ic, 'session_select',
    { methods: ['eth_accounts', 'eth_chainId'] },
    { methods: ['eth_accounts', 'eth_chainId'] });
  add('session-ping', ci, 'session_ping', {}, true);
  add('session-reconnect', ci, 'session_reconnect',
    { pubkey: NEXT_KEY, relays: RELAYS }, { relays: RELAYS });
  add('reconnect-confirmation', {
    from: 'consumer-next', to: 'inviter',
  }, 'session_ping', {}, true);
  add('session-close', ci, 'session_close', {}, true);
  add('session-batch', ic, 'session_batch', {
    requests: [
      { id: 101, method: 'eth_chainId' },
      { id: 102, method: 'eth_call', params: [{ to: CONTRACT, data: '0x' }, 'latest'] },
    ],
  }, { results: [{ id: 101, result: '0x1' }, { id: 102, result: '0x00' }] });
  for (const [name, value] of [
    ['connect', { chainId: '0x1' }],
    ['disconnect', { code: 4900, message: 'Provider disconnected' }],
    ['chainChanged', '0x1'],
    ['accountsChanged', [ACCOUNT]],
    ['message', { type: 'eth_subscription', data: { result: '0x1' } }],
  ] as const) {
    add(`session-event-${name}`, ci, 'session_event', { name, value }, true);
  }
  add('eth-chainId', ic, 'eth_chainId', [], '0x1');
  add('eth-accounts', ic, 'eth_accounts', [], [ACCOUNT]);
  add('eth-requestAccounts', ic, 'eth_requestAccounts', [], [ACCOUNT]);
  add('eth-call', ic, 'eth_call', [{ to: CONTRACT, data: '0x' }, 'latest'], '0x00', '0x1');
  add('eth-estimateGas', ic, 'eth_estimateGas', [{ to: CONTRACT, data: '0x' }], '0x5208');
  add('eth-sendTransaction', ic, 'eth_sendTransaction', [{
    from: ACCOUNT, to: CONTRACT, value: '0x0', data: '0x',
  }], `0x${'aa'.repeat(32)}`);
  const accessManifest = parseAccessManifest({
    v: 1, chainId: '0x1',
    contracts: [{
      address: CONTRACT, name: 'Example token', standard: 'erc20',
      abiCid: manifestLeaves.find((item) => item.role === 'abi')!.cid,
      descriptorCid: manifestLeaves.find((item) => item.role === 'clearSigning')!.cid,
      functions: [{
        signature: 'balanceOf(address)', kind: 'read', returns: 'uint256',
      }],
    }],
  });
  add('evm-manifest', ic, 'evm_manifest', { manifest: accessManifest },
    { cid: manifestCid(accessManifest), accepted: true });
  add('wallet-sendCalls', ic, 'wallet_sendCalls', [{
    version: '2.0.0', chainId: '0x1', from: ACCOUNT, atomicRequired: false,
    calls: [{ to: CONTRACT, data: '0x', value: '0x0' }],
  }], { id: `0x${'bb'.repeat(32)}` });
  add('wallet-watchAsset', ic, 'wallet_watchAsset', {
    type: 'ERC20', options: {
      address: CONTRACT, symbol: 'EX', decimals: 18, chainId: '0x1',
    },
  }, true);
  add('wallet-switchEthereumChain', ic, 'wallet_switchEthereumChain',
    [{ chainId: '0x1' }], null);
  add('personal-sign', ic, 'personal_sign', ['0x6869', ACCOUNT],
    evmSignature(hashMessage({ raw: '0x6869' })));
  add('eth-signTypedData-v4', ic, 'eth_signTypedData_v4',
    [ACCOUNT, JSON.stringify(TYPED_DATA)], evmSignature(hashTypedData(TYPED_DATA)));
  const whisperId = ++consumerId;
  entries.push({
    name: 'whisper-session-connect.request', direction: ci, profile: 'whisper',
    raw: {
      id: whisperId, method: 'session_connect', params: {
        version: '1', role: 'wallet', secret: '88'.repeat(32),
        envelope: 'nip44', retention: 0, relays: RELAYS, methods: ['app.echo'],
      },
    },
  });
  entries.push({
    name: 'whisper-session-connect.response', direction: ic, profile: 'whisper',
    raw: {
      id: whisperId, result: {
        version: '1', role: 'dapp', envelope: 'nip44',
        retention: 0, relays: RELAYS, methods: ['app.echo'],
      },
    },
  });
  entries.push({
    name: 'whisper-session-capabilities.request', direction: ci, profile: 'whisper',
    raw: { id: ++consumerId, method: 'session_capabilities', params: {} },
  });
  entries.push({
    name: 'whisper-session-capabilities.response', direction: ic, profile: 'whisper',
    raw: { id: consumerId, result: { methods: ['app.echo'] } },
  });
  entries.push({
    name: 'whisper-application.request', direction: ci, profile: 'whisper',
    raw: { id: ++consumerId, method: 'app.echo', params: { text: 'hello' } },
  });
  entries.push({
    name: 'whisper-application.response', direction: ic, profile: 'whisper',
    raw: { id: consumerId, result: { text: 'hello' } },
  });
  entries.push({
    name: 'whisper-session-event.request', direction: ci, profile: 'whisper',
    raw: {
      id: ++consumerId, method: 'session_event',
      params: { name: 'chainChanged', value: '0x1' },
    },
  });
  entries.push({
    name: 'whisper-session-event.response', direction: ic, profile: 'whisper',
    raw: { id: consumerId, error: { code: 4200, message: 'Not an EVM provider profile' } },
  });
  for (const [name, code, message] of [
    ['invalid-params', -32602, 'Conflicting method chain ID'],
    ['not-selected', 4100, 'Method is not selected'],
    ['unknown-control', 4200, 'Unknown session method'],
    ['chain-unavailable', 4901, 'Chain unavailable while connected elsewhere'],
  ] as const) {
    entries.push({
      name: `error-${name}`, direction: ci,
      raw: { id: ++consumerId, error: { code, message } },
    });
  }
  // Complete pairing samples for both NIP-59 retention modes. Each is an
  // independent invitation with a distinct admission secret and request ids.
  for (const [name, retention] of [['ephemeral', 0], ['stored', 60]] as const) {
    const mode = 'nip59';
    const connectId = ++consumerId;
    entries.push({
      name: `envelope-nip59-${name}`, direction: ci, mode, retention,
      raw: {
        id: connectId, method: 'session_connect', params: {
          version: '1', role: 'wallet', secret: (name === 'ephemeral' ? '99' : 'aa').repeat(32),
          envelope: mode, retention, relays: RELAYS, methods: CONSUMER_METHODS,
        },
      },
    });
    entries.push({
      name: `envelope-nip59-${name}.response`, direction: ic, mode, retention,
      raw: {
        id: connectId, result: {
          version: '1', role: 'dapp', envelope: mode, retention,
          relays: RELAYS, methods: INVITER_METHODS,
        },
      },
    });
    const confirmId = ++consumerId;
    entries.push({
      name: `envelope-nip59-${name}-confirmation.request`, direction: ci, mode, retention,
      raw: { id: confirmId, method: 'session_capabilities', params: {} },
    });
    entries.push({
      name: `envelope-nip59-${name}-confirmation.response`, direction: ic, mode, retention,
      raw: { id: confirmId, result: { methods: INVITER_METHODS } },
    });
  }
  return entries;
}

function makeChunk(): ChunkVector {
  const bytes = utf8.encode('{"result":"0x1"}');
  const texts = [
    'chunk:v1:0:eyJyZXN1bHQ',
    'chunk:v1:1:IjoiMHgxIn0',
  ];
  const sha = bytesToHex(sha256(bytes));
  const envelopes: Array<[Mode, number]> = [['nip44', 0], ['nip59', 0], ['nip59', 30]];
  const chunks = envelopes.map(([envelope, retention]) => {
    const events = texts.map((plaintext) => buildEvent({
      secretKey: CONSUMER_KEY,
      recipientPubkey: INVITER,
      plaintext,
      envelope,
      retention,
      now: NOW,
      maxPastSeconds: 0,
    }));
    return {
      envelope,
      retention,
      events,
      descriptor: {
        events: events.map((event) => event.id),
        totalBytes: bytes.length,
        sha256: sha,
        timeoutMs: 120_000,
      },
    };
  });
  const vector: ChunkVector = { type: 'chunk', clock: NOW, chunks };
  checkChunk(vector);
  return vector;
}

function checkChunk(vector: ChunkVector): void {
  assert(vector.type === 'chunk' && vector.clock === NOW &&
    vector.chunks.length === 3, 'invalid chunk vector');
  const expected = new Map([
    ['nip44:0', 24133],
    ['nip59:0', 21059],
    ['nip59:30', 1059],
  ]);
  const pieces = [
    'chunk:v1:0:eyJyZXN1bHQ',
    'chunk:v1:1:IjoiMHgxIn0',
  ];
  const assembled = Buffer.concat(pieces.map((piece) =>
    Buffer.from(piece.slice(piece.indexOf(':', 9) + 1), 'base64url')));
  assert(bytesToHex(sha256(assembled)) ===
    '398929667c4a7f22a89ac32c459e5f860750eee14ee45ccb73ebd6b92a93aa44',
  'chunk byte fixture mismatch');
  for (const item of vector.chunks) {
    const kind = expected.get(`${item.envelope}:${item.retention}`);
    assert(kind !== undefined && item.events.length === 2 &&
      item.descriptor.events.length === 2 &&
      item.descriptor.totalBytes === assembled.length &&
      item.descriptor.sha256 === bytesToHex(sha256(assembled)) &&
      item.descriptor.timeoutMs === 120_000, 'invalid chunk descriptor');
    item.events.forEach((event, index) => {
      assert(event.kind === kind && getEventHash(event) === event.id &&
        verifyEvent(event), 'invalid chunk event');
      const opened = openEvent({
        secretKey: INVITER_KEY, envelope: item.envelope, event, now: NOW,
      });
      assert(opened.senderPubkey === CONSUMER && opened.plaintext === pieces[index],
        'invalid chunk plaintext or sender');
      assert(item.descriptor.events[index] === event.id, 'wrong chunk event order');
    });
  }
}

function seed64(tag: string): Uint8Array {
  return Uint8Array.from([
    ...sha256(utf8.encode(`${tag}:a`)),
    ...sha256(utf8.encode(`${tag}:b`)),
  ]);
}

function makePq(): PqVector {
  const suites: PqSuite[] = ['ml-kem-768', 'ml-kem-1024'];
  const k768 = generatePqKeyPair('ml-kem-768', seed64('ercx-vector-ml-kem-768'));
  const k1024 = generatePqKeyPair('ml-kem-1024', seed64('ercx-vector-ml-kem-1024'));
  const leaves = [
    { suite: 'ml-kem-768' as const, publicKey: k768.publicKey },
    { suite: 'ml-kem-1024' as const, publicKey: k1024.publicKey },
  ];
  const leafDigestsHex = leaves.map((leaf) => pqKeyDigestHex(leaf.suite, leaf.publicKey));
  const merkleRootHex = pqMerkleRootHex(leafDigestsHex);
  const selectedIndex = 1;
  const selectedSuite: PqSuite = 'ml-kem-1024';
  const merkleProofHex = pqMerkleProofHex(leafDigestsHex, selectedIndex);
  const secretBytes = sha256(utf8.encode('ercx-vector-pq-secret'));
  const secretHex = bytesToHex(secretBytes);
  const uri = createConnectorUri({
    scheme: 'dapp',
    authority: 'app.example',
    chainId: 1,
    role: 'dapp',
    secret: secretHex,
    relays: RELAYS,
    pubkey: INVITER,
    pq: suites,
    pqDigest: merkleRootHex,
    envelope: 'nip59',
    retention: 0,
  });
  const encapMsg = sha256(utf8.encode('ercx-vector-pq-encap-msg'));
  const { cipherText, sharedSecret } = encapsulatePq(selectedSuite, k1024.publicKey, encapMsg);
  const transcript = utf8.encode(
    `connect=v1|pq|${selectedSuite}|${INVITER}|${CONSUMER}|${merkleRootHex}`,
  );
  const keys = deriveHybridDirectionalKeys({
    suite: selectedSuite,
    classicalSecret: secretBytes,
    pqSecret: sharedSecret,
    salt: secretBytes,
    transcript,
  });
  const nonce = sha256(utf8.encode('ercx-vector-pq-nonce')).slice(0, 24);
  const plaintext = JSON.stringify({ id: 1, method: 'eth_chainId', params: [] });
  const frameBytes = sealPqFrame(keys.inviterToResponder, utf8.encode(plaintext), undefined, nonce);
  const pqFrame = `pq:v1:${encodeBase64Url(frameBytes)}`;
  const wrappedEvent = buildEvent({
    secretKey: INVITER_KEY,
    recipientPubkey: CONSUMER,
    plaintext: pqFrame,
    envelope: 'nip59',
    retention: 0,
    now: NOW,
    maxPastSeconds: 0,
  });
  const vector: PqVector = {
    type: 'pq',
    clock: NOW,
    suites,
    selectedSuite,
    selectedIndex,
    secretHex,
    uri,
    merkleRootHex,
    leafDigestsHex,
    merkleProofHex,
    ekBase64Url: encodeBase64Url(k1024.publicKey),
    ctBase64Url: encodeBase64Url(cipherText),
    sharedSecretHex: bytesToHex(sharedSecret),
    transcriptHex: bytesToHex(transcript),
    kI2rHex: bytesToHex(keys.inviterToResponder),
    kR2iHex: bytesToHex(keys.responderToInviter),
    nonceHex: bytesToHex(nonce),
    plaintext,
    pqFrame,
    wrappedEvent,
  };
  checkPq(vector);
  return vector;
}

function checkPq(vector: PqVector): void {
  assert(vector.type === 'pq' && vector.clock === NOW, 'invalid pq vector header');
  const parsed = parseConnectorUri(vector.uri);
  assert(parsed.pubkey === INVITER && parsed.pqDigest === vector.merkleRootHex,
    'hybrid 64B URI parse mismatch');
  equal(parsed.pq, vector.suites, 'pq suites in URI');
  assert(parsed.envelope === 'nip59', 'pq URI must use nip59');

  const k1024 = generatePqKeyPair('ml-kem-1024', seed64('ercx-vector-ml-kem-1024'));
  const ek = decodeBase64Url(vector.ekBase64Url);
  assert(bytesToHex(ek) === bytesToHex(k1024.publicKey), 'ek mismatch');
  assert(verifyPqMerkleProofHex(
    vector.suites,
    vector.selectedSuite,
    ek,
    vector.merkleProofHex,
    vector.merkleRootHex,
  ), 'pq merkle proof verification failed');

  const ct = decodeBase64Url(vector.ctBase64Url);
  const decapsulated = decapsulatePq(vector.selectedSuite, ct, k1024.secretKey);
  assert(bytesToHex(decapsulated) === vector.sharedSecretHex, 'ml-kem decapsulation mismatch');

  const secretBytes = hexToBytes(vector.secretHex);
  const keys = deriveHybridDirectionalKeys({
    suite: vector.selectedSuite,
    classicalSecret: secretBytes,
    pqSecret: decapsulated,
    salt: secretBytes,
    transcript: hexToBytes(vector.transcriptHex),
  });
  assert(bytesToHex(keys.inviterToResponder) === vector.kI2rHex, 'k_i2r derivation mismatch');
  assert(bytesToHex(keys.responderToInviter) === vector.kR2iHex, 'k_r2i derivation mismatch');

  assert(vector.wrappedEvent.kind === 21059 &&
    getEventHash(vector.wrappedEvent) === vector.wrappedEvent.id &&
    verifyEvent(vector.wrappedEvent), 'invalid pq outer NIP-59 event');
  const openedOuter = openEvent({
    secretKey: CONSUMER_KEY,
    envelope: 'nip59',
    event: vector.wrappedEvent,
    now: NOW,
  });
  assert(openedOuter.senderPubkey === INVITER && openedOuter.plaintext === vector.pqFrame,
    'invalid pq outer plaintext or sender');
  assert(vector.pqFrame.startsWith('pq:v1:'), 'missing pq:v1: prefix');
  const openedInner = new TextDecoder().decode(
    openPqFrame(keys.inviterToResponder, decodeBase64Url(vector.pqFrame.slice(6))),
  );
  assert(openedInner === vector.plaintext, 'pq:v1: decrypted plaintext mismatch');
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'check';
  assert(command === 'write' || command === 'check', 'usage: bun tests/fixtures/raw/vectors.ts [write|check]');
  if (command === 'write') {
    await writeFile(`${DIR}manifest.json`, `${JSON.stringify(makeManifest(), null, 2)}\n`);
    await writeFile(`${DIR}chunk.json`, `${JSON.stringify(makeChunk(), null, 2)}\n`);
    await writeFile(`${DIR}pq.json`, `${JSON.stringify(makePq(), null, 2)}\n`);
  }
  const manifest = JSON.parse(await readFile(`${DIR}manifest.json`, 'utf8')) as ManifestVector;
  const chunk = JSON.parse(await readFile(`${DIR}chunk.json`, 'utf8')) as ChunkVector;
  const pq = JSON.parse(await readFile(`${DIR}pq.json`, 'utf8')) as PqVector;
  const samples = examples(manifest.leaves);
  const catalog = samples.map((item) => ({
    file: `${item.name}.json`,
    kind: item.name.split('.')[0],
    from: item.direction.from,
    to: item.direction.to,
  }));
  const expected = [
    'catalog.json', 'chunk.json', 'manifest.json', 'pq.json',
    ...catalog.map((item) => item.file),
  ].sort();
  if (command === 'write') {
    for (const item of samples) {
      const vector = makeWire(item.raw, item.direction, item.mode, item.retention, item.profile);
      await writeFile(`${DIR}${item.name}.json`, `${JSON.stringify(vector, null, 2)}\n`);
    }
    await writeFile(`${DIR}catalog.json`, `${JSON.stringify(catalog, null, 2)}\n`);
  }
  const files = (await readdir(DIR)).filter((file) => file.endsWith('.json')).sort();
  equal(files, expected, 'fixture catalog files');
  equal(JSON.parse(await readFile(`${DIR}catalog.json`, 'utf8')), catalog, 'catalog');
  for (const item of catalog) {
    const vector = JSON.parse(await readFile(`${DIR}${item.file}`, 'utf8')) as WireVector;
    equal(vector.raw, samples.find((sample) => `${sample.name}.json` === item.file)?.raw,
      `${item.file} raw command`);
    checkWire(vector);
  }
  const personal = JSON.parse(await readFile(`${DIR}personal-sign.response.json`, 'utf8')) as WireVector;
  assert(await recoverMessageAddress({
    message: { raw: '0x6869' }, signature: personal.raw.result as `0x${string}`,
  }).then((address) => address.toLowerCase()) === ACCOUNT,
  'personal_sign result is not an EVM signature');
  const typed = JSON.parse(await readFile(`${DIR}eth-signTypedData-v4.response.json`, 'utf8')) as WireVector;
  assert(await recoverTypedDataAddress({
    ...TYPED_DATA, signature: typed.raw.result as `0x${string}`,
  }).then((address) => address.toLowerCase()) === ACCOUNT,
  'eth_signTypedData_v4 result is not an EIP-712 signature');
  checkManifest(manifest);
  checkChunk(chunk);
  checkPq(pq);
  console.log(`raw vectors ok: ${catalog.length} signed events + ${manifest.variants.length} manifest ${manifest.variants.length === 1 ? 'variant' : 'variants'} + ${chunk.chunks.length} chunk envelopes + 1 pq hybrid vector`);
}

await main();
