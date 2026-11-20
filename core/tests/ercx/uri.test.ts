import { expect, test } from 'bun:test';
import {
  createErcXConnectorUri,
  decodeBase64Url,
  encodeBase64Url,
  isErcXConnectorUri,
  normalizeErcXPublicKey,
  normalizeErcXRelay,
  parseErcXConnectorUri,
  resolveErcXChainContext,
} from 'dapp-connect/ercx';
import { nip19 } from 'nostr-tools';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

const secret = bytesToHex(randomBytes(32));
const pubkey = 'a'.repeat(64);
const relays = ['wss://relay.example', 'wss://backup.example'];

test('documented web3 and whisper connector examples parse as distinct profiles', () => {
  const fixedSecret = '11'.repeat(32);
  const fixedKey = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const query = `connect=v1&role=dapp&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F`;
  const web3 = `web3://app.eth/?${query}&pubkey=${fixedKey}&origin=https%3A%2F%2Fapp.example&methods=eth_call&manifest=.%2Fmanifest.cbor`;
  const whisper = `whisper://${fixedKey}/?connect=v1&role=peer&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F`;
  expect(parseErcXConnectorUri(web3)).toMatchObject({
    scheme: 'web3', authority: 'app.eth', pubkey: fixedKey,
    origin: 'https://app.example', manifest: './manifest.cbor',
    methods: ['eth_call'], chainId: 1,
  });
  expect(parseErcXConnectorUri(whisper)).toMatchObject({
    scheme: 'whisper', authority: fixedKey, chainId: 1, relays: ['wss://relay.example/'],
  });
  expect(parseErcXConnectorUri(whisper).pubkey).toBeUndefined();
});

test('dapp URI is a distinct EVM profile with the invite-fixed envelope', () => {
  const invite = createErcXConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey,
    relays, envelope: 'nip44', retention: 0,
  });
  expect(invite.startsWith('dapp://app.eth/?connect=v1&')).toBe(true);
  expect(parseErcXConnectorUri(invite)).toMatchObject({
    scheme: 'dapp', envelope: 'nip44', retention: 0,
  });
  expect(() => parseErcXConnectorUri(invite.replace('dapp://', 'bunker://'))).toThrow();
  expect(() => parseErcXConnectorUri(invite.replace('connect=v1', 'connect=v2'))).toThrow();
  expect(() => parseErcXConnectorUri(`${invite}&expiry=1`)).toThrow('expired');
});

test('ERC-X URI round-trips and defaults the connection chain to 1', () => {
  const uri = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret,
    pubkey, relays, methods: ['eth_call', 'personal_sign'],
  });
  expect(uri.startsWith('web3://app.eth/?connect=v1&')).toBe(true);
  const parsed = parseErcXConnectorUri(uri);
  expect(parsed).toMatchObject({
    scheme: 'web3', authority: 'app.eth', chainId: 1, role: 'dapp',
    secret, pubkey, relays: ['wss://backup.example/', 'wss://relay.example/'],
    methods: ['eth_call', 'personal_sign'],
  });
});

test('ERC-X URI supports key authority, explicit origin, whisper, chain and expiry', () => {
  const uri = createErcXConnectorUri({
    scheme: 'whisper', authority: pubkey, chainId: 137, role: 'agent',
    secret, relays, expiry: 2_000_000_000,
  });
  const parsed = parseErcXConnectorUri(uri);
  expect(parsed).toMatchObject({
    scheme: 'whisper', authority: pubkey, chainId: 137,
    role: 'agent', relays: ['wss://backup.example/', 'wss://relay.example/'],
    expiry: 2_000_000_000,
  });
  expect(parsed.pubkey).toBeUndefined();
  expect(parsed.origin).toBeUndefined();

  const address = createErcXConnectorUri({
    scheme: 'web3', authority: '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb',
    role: 'wallet', secret, pubkey, relays,
    origin: 'https://app.example', chainId: 1,
  });
  expect(parseErcXConnectorUri(address).origin).toBe('https://app.example');
});

test('ERC-X URI rejects malformed, ambiguous, or unsafe values', () => {
  for (const invalid of [
    'short', `0x${secret}`, secret.toUpperCase(),
    secret.slice(1), `${secret}00`,
    Buffer.from(randomBytes(32)).toString('base64url'),
  ]) {
    expect(() => createErcXConnectorUri({
      scheme: 'web3', authority: 'app.eth', role: 'dapp', secret: invalid,
      pubkey, relays,
    })).toThrow('secret');
  }
  expect(() => createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: '', secret, pubkey, relays,
  })).toThrow('role');
  expect(() => createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays: [],
  })).toThrow('relays');
  expect(() => createErcXConnectorUri({
    scheme: 'web3', authority: pubkey, role: 'dapp', secret, relays,
    origin: 'https://app.eth',
  })).toThrow('origin');
  expect(() => createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, relays,
  })).toThrow('pubkey');
  expect(() => parseErcXConnectorUri(
    `web3://app.eth/?connect=v1&connect=v1&role=x&secret=${secret}`,
  )).toThrow('duplicate');
  expect(() => parseErcXConnectorUri(
    `web3://app.eth/?connect=v2&role=x&secret=${secret}&relays=${encodeURIComponent('wss://relay.example')}`,
  )).toThrow('version');
  expect(() => parseErcXConnectorUri(
    `web3://app.eth/?connect=v1&role=x&secret=${secret}&relays=${encodeURIComponent('ws://relay.example')}`,
  )).toThrow('relay');
  expect(isErcXConnectorUri('web3://app.eth/')).toBe(false);
});

test('ENS-style authorities do not imply an origin; ordinary DNS does', () => {
  const ens = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
  });
  expect(parseErcXConnectorUri(ens).origin).toBeUndefined();

  for (const authority of ['app.wei', 'app.gwei']) {
    const name = createErcXConnectorUri({
      scheme: 'web3', authority, role: 'dapp', secret, pubkey, relays,
    });
    expect(parseErcXConnectorUri(name)).toMatchObject({ authority });
    expect(parseErcXConnectorUri(name).origin).toBeUndefined();
  }

  const dns = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.example', role: 'dapp', secret, pubkey, relays,
  });
  expect(parseErcXConnectorUri(dns).origin).toBe('https://app.example');

  const explicit = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    origin: 'https://app.example',
  });
  expect(parseErcXConnectorUri(explicit).origin).toBe('https://app.example');
});

test('ENS TLD belongs in the authority, never in the URI path', () => {
  const ens = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.wei', role: 'dapp', secret, pubkey, relays,
  });
  expect(ens.startsWith('web3://app.wei/?connect=v1&')).toBe(true);
  for (const uri of [
    `web3://app.eth/.eth?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
    `whisper://app.gwei/.gwei?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
    `web3://domain.com/.eth?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
  ]) {
    expect(() => parseErcXConnectorUri(uri)).toThrow('URI');
  }
});

test('npub is accepted only at the input boundary and normalized to hex', () => {
  const npub = nip19.npubEncode(pubkey);
  expect(normalizeErcXPublicKey(npub)).toBe(pubkey);
  const uri = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey: npub, relays,
  });
  expect(uri).toContain(`pubkey=${pubkey}`);
  expect(() => parseErcXConnectorUri(
    `web3://app.eth/?connect=v1&role=dapp&secret=${secret}&pubkey=${npub}&relays=${encodeURIComponent(relays[0]!)}`,
  )).toThrow('pubkey');
});

test('effective chain precedence is request, provider, then connection default', () => {
  expect(resolveErcXChainContext('0x89', 1, 1)).toBe('0x89');
  expect(resolveErcXChainContext(undefined, 137, 1)).toBe('0x89');
  expect(resolveErcXChainContext(undefined, undefined, 1)).toBe('0x1');
  expect(() => resolveErcXChainContext('0x01', undefined, 1)).toThrow('chain ID');
});

test('envelope and numeric retention are explicit URI choices', () => {
  const direct = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    envelope: 'nip44',
  });
  expect(direct).toContain('envelope=nip44');
  expect(parseErcXConnectorUri(direct)).toMatchObject({ envelope: 'nip44' });
  expect(parseErcXConnectorUri(direct).retention).toBe(0);

  const stored = createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    retention: 300,
  });
  expect(stored).toContain('envelope=nip59');
  expect(stored).toContain('retention=300');
  expect(parseErcXConnectorUri(stored)).toMatchObject({
    envelope: 'nip59', retention: 300,
  });

  expect(() => createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    envelope: 'nip44', retention: 300,
  })).toThrow('retention');
  expect(() => parseErcXConnectorUri(
    `web3://app.eth/?connect=v1&role=dapp&secret=${secret}&route=tag&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`,
  )).toThrow('route');
});

test('expiry and chain suffix are canonical decimals without leading zeros', () => {
  const base = `connect=v1&role=dapp&secret=${secret}&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`;
  for (const expiry of ['0', '01', '1e9', '0x10', '1.5', ' 100']) {
    expect(() => parseErcXConnectorUri(`web3://app.eth/?${base}&expiry=${encodeURIComponent(expiry)}`))
      .toThrow('expiry');
  }
  expect(parseErcXConnectorUri(`web3://app.eth/?${base}&expiry=2000000000`).expiry)
    .toBe(2_000_000_000);
  expect(() => parseErcXConnectorUri(`web3://app.eth/?${base}&expiry=${'9'.repeat(25)}`))
    .toThrow('expiry');
  for (const authority of ['app.eth:01', 'app.eth:0', 'app.eth:007']) {
    expect(() => parseErcXConnectorUri(`web3://${authority}/?${base}`)).toThrow('authority');
  }
  expect(parseErcXConnectorUri(`web3://app.eth:137/?${base}`).chainId).toBe(137);
});

test('unknown and renamed URI parameters are rejected', () => {
  const base = `connect=v1&role=dapp&secret=${secret}&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`;
  for (const parameter of ['encrypt=nip44', 'storage=300', 'padding=abcd', 'unknown=1']) {
    expect(() => parseErcXConnectorUri(`web3://app.eth/?${base}&${parameter}`))
      .toThrow('not supported');
  }
});

test('manifest references require a canonical CIDv1 or bounded relative path', () => {
  const cid = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
  const dagPbCid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const withManifest = (manifest: string) => createErcXConnectorUri({
    scheme: 'web3', authority: 'app.eth', role: 'dapp', secret, pubkey, relays, manifest,
  });
  expect(parseErcXConnectorUri(withManifest(cid)).manifest).toBe(cid);
  // Only dag-cbor envelopes are referenced; dag-pb and other codecs reject.
  expect(() => withManifest(dagPbCid)).toThrow('manifest');
  expect(parseErcXConnectorUri(withManifest('./manifest.cbor')).manifest).toBe('./manifest.cbor');
  for (const invalid of [
    'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswukz',
    'bafyinvalid',
    './',
    './a/../b',
    './a//b',
    './a?b',
    './a%2F..%2Fb',
    './a%252F..%252Fb',
  ]) {
    expect(() => withManifest(invalid)).toThrow('manifest');
  }
  const uri = withManifest('./manifest.cbor');
  expect(() => parseErcXConnectorUri(
    uri.replace('manifest=.%2Fmanifest.cbor', 'manifest=.%2Fa%252F..%252Fb'),
  )).toThrow('manifest');
});

test('base64url helpers are canonical and browser-safe', () => {
  const encoded = encodeBase64Url(new Uint8Array(32).fill(7));
  expect(encoded).toHaveLength(43);
  expect([...decodeBase64Url(encoded)]).toEqual(new Array(32).fill(7));
  expect(() => decodeBase64Url(`${encoded}=`)).toThrow('base64url');
});

test('relay normalization removes default ports and enforces transport safety', () => {
  expect(normalizeErcXRelay('wss://Relay.Example:443')).toBe('wss://relay.example/');
  expect(normalizeErcXRelay('ws://localhost:80/path')).toBe('ws://localhost/path');
  expect(() => normalizeErcXRelay('wss://user:pass@relay.example')).toThrow('relay');
  expect(() => normalizeErcXRelay('https://relay.example')).toThrow('relay');
});

test('ERC-X accepts the empty-path URI form and a chain suffix', () => {
  const fixedSecret = '22'.repeat(32);
  const key = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const query = `connect=v1&role=dapp&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F&pubkey=${key}`;
  expect(parseErcXConnectorUri(`dapp://app.eth?${query}`)).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', chainId: 1,
  });
  expect(parseErcXConnectorUri(`dapp://app.eth:5?${query}`)).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', chainId: 5,
  });
  expect(() => parseErcXConnectorUri(`dapp://app.eth/x?${query}`)).toThrow();
});
