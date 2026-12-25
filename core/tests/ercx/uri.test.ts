import { expect, test } from 'bun:test';
import {
  normalizeManifest,
  createConnectorUri,
  decodeBase64Url,
  encodeBase64Url,
  isConnectorUri,
  normalizePublicKey,
  normalizeRelay,
  parseConnectorUri,
  resolveChainContext,
} from 'dapp-connect/ercx';
import { nip19 } from 'nostr-tools';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

const secret = bytesToHex(randomBytes(32));
const pubkey = 'a'.repeat(64);
const relays = ['wss://relay.example', 'wss://backup.example'];

test('documented dapp and whisper connector examples parse as distinct profiles', () => {
  const fixedSecret = '11'.repeat(32);
  const fixedKey = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const query = `connect=v1&role=dapp&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F`;
  const dapp = `dapp://app.eth/?${query}&pubkey=${fixedKey}&origin=https%3A%2F%2Fapp.example&methods=eth_call&manifest=.%2Fmanifest.cbor`;
  const whisper = `whisper://${fixedKey}/?connect=v1&role=peer&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F`;
  expect(parseConnectorUri(dapp)).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', pubkey: fixedKey,
    origin: 'https://app.example', manifest: './manifest.cbor',
    methods: ['eth_call'], chainId: 1,
  });
  expect(parseConnectorUri(whisper)).toMatchObject({
    scheme: 'whisper', authority: fixedKey, chainId: 1, relays: ['wss://relay.example/'],
  });
  expect(parseConnectorUri(whisper).pubkey).toBeUndefined();
});

test('dapp URI is a distinct EVM profile with the invite-fixed envelope', () => {
  const invite = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey,
    relays, envelope: 'nip44', retention: 0,
  });
  expect(invite.startsWith('dapp://app.eth/?connect=v1&')).toBe(true);
  expect(parseConnectorUri(invite)).toMatchObject({
    scheme: 'dapp', envelope: 'nip44', retention: 0,
  });
  expect(() => parseConnectorUri(invite.replace('dapp://', 'bunker://'))).toThrow();
  expect(() => parseConnectorUri(invite.replace('connect=v1', 'connect=v2'))).toThrow();
  expect(() => parseConnectorUri(`${invite}&expiry=1`)).toThrow('expired');
});

test('URI round-trips and defaults the connection chain to 1', () => {
  const uri = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret,
    pubkey, relays, methods: ['eth_call', 'personal_sign'],
  });
  expect(uri.startsWith('dapp://app.eth/?connect=v1&')).toBe(true);
  const parsed = parseConnectorUri(uri);
  expect(parsed).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', chainId: 1, role: 'dapp',
    secret, pubkey, relays: ['wss://backup.example/', 'wss://relay.example/'],
    methods: ['eth_call', 'personal_sign'],
  });
});

test('URI supports key authority, explicit origin, whisper, chain and expiry', () => {
  const uri = createConnectorUri({
    scheme: 'whisper', authority: pubkey, chainId: 137, role: 'agent',
    secret, relays, expiry: 2_000_000_000,
  });
  const parsed = parseConnectorUri(uri);
  expect(parsed).toMatchObject({
    scheme: 'whisper', authority: pubkey, chainId: 137,
    role: 'agent', relays: ['wss://backup.example/', 'wss://relay.example/'],
    expiry: 2_000_000_000,
  });
  expect(parsed.pubkey).toBeUndefined();
  expect(parsed.origin).toBeUndefined();

  const address = createConnectorUri({
    scheme: 'dapp', authority: '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb',
    role: 'wallet', secret, pubkey, relays,
    origin: 'https://app.example', chainId: 1,
  });
  expect(parseConnectorUri(address).origin).toBe('https://app.example');
});

test('URI rejects malformed, ambiguous, or unsafe values', () => {
  for (const invalid of [
    'short', `0x${secret}`, secret.toUpperCase(),
    secret.slice(1), `${secret}00`,
    Buffer.from(randomBytes(32)).toString('base64url'),
  ]) {
    expect(() => createConnectorUri({
      scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret: invalid,
      pubkey, relays,
    })).toThrow('secret');
  }
  expect(() => createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: '', secret, pubkey, relays,
  })).toThrow('role');
  expect(() => createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays: [],
  })).toThrow('relays');
  expect(() => createConnectorUri({
    scheme: 'dapp', authority: pubkey, role: 'dapp', secret, relays,
    origin: 'https://app.eth',
  })).toThrow('origin');
  expect(() => createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, relays,
  })).toThrow('pubkey');
  expect(() => parseConnectorUri(
    `dapp://app.eth/?connect=v1&connect=v1&role=x&secret=${secret}`,
  )).toThrow('duplicate');
  expect(() => parseConnectorUri(
    `dapp://app.eth/?connect=v2&role=x&secret=${secret}&relays=${encodeURIComponent('wss://relay.example')}`,
  )).toThrow('version');
  expect(() => parseConnectorUri(
    `dapp://app.eth/?connect=v1&role=x&secret=${secret}&relays=${encodeURIComponent('ws://relay.example')}`,
  )).toThrow('relay');
  expect(isConnectorUri('dapp://app.eth/')).toBe(false);
});

test('ENS-style authorities do not imply an origin; ordinary DNS does', () => {
  const ens = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
  });
  expect(parseConnectorUri(ens).origin).toBeUndefined();

  for (const authority of ['app.wei', 'app.gwei']) {
    const name = createConnectorUri({
      scheme: 'dapp', authority, role: 'dapp', secret, pubkey, relays,
    });
    expect(parseConnectorUri(name)).toMatchObject({ authority });
    expect(parseConnectorUri(name).origin).toBeUndefined();
  }

  const dns = createConnectorUri({
    scheme: 'dapp', authority: 'app.example', role: 'dapp', secret, pubkey, relays,
  });
  expect(parseConnectorUri(dns).origin).toBe('https://app.example');

  const explicit = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    origin: 'https://app.example',
  });
  expect(parseConnectorUri(explicit).origin).toBe('https://app.example');
});

test('ENS TLD belongs in the authority, never in the URI path', () => {
  const ens = createConnectorUri({
    scheme: 'dapp', authority: 'app.wei', role: 'dapp', secret, pubkey, relays,
  });
  expect(ens.startsWith('dapp://app.wei/?connect=v1&')).toBe(true);
  for (const uri of [
    `dapp://app.eth/.eth?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
    `whisper://app.gwei/.gwei?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
    `dapp://domain.com/.eth?connect=v1&role=dapp&secret=${secret}&pubkey=${pubkey}&relays=${encodeURIComponent(relays[0]!)}`,
  ]) {
    expect(() => parseConnectorUri(uri)).toThrow('URI');
  }
});

test('npub is accepted only at the input boundary and normalized to hex', () => {
  const npub = nip19.npubEncode(pubkey);
  expect(normalizePublicKey(npub)).toBe(pubkey);
  const uri = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey: npub, relays,
  });
  expect(uri).toContain(`pubkey=${pubkey}`);
  expect(() => parseConnectorUri(
    `dapp://app.eth/?connect=v1&role=dapp&secret=${secret}&pubkey=${npub}&relays=${encodeURIComponent(relays[0]!)}`,
  )).toThrow('pubkey');
});

test('effective chain precedence is request, provider, then connection default', () => {
  expect(resolveChainContext('0x89', 1, 1)).toBe('0x89');
  expect(resolveChainContext(undefined, 137, 1)).toBe('0x89');
  expect(resolveChainContext(undefined, undefined, 1)).toBe('0x1');
  expect(() => resolveChainContext('0x01', undefined, 1)).toThrow('chain ID');
});

test('envelope and numeric retention are explicit URI choices', () => {
  const direct = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    envelope: 'nip44',
  });
  expect(direct).toContain('envelope=nip44');
  expect(parseConnectorUri(direct)).toMatchObject({ envelope: 'nip44' });
  expect(parseConnectorUri(direct).retention).toBe(0);

  const stored = createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    retention: 300,
  });
  expect(stored).toContain('envelope=nip59');
  expect(stored).toContain('retention=300');
  expect(parseConnectorUri(stored)).toMatchObject({
    envelope: 'nip59', retention: 300,
  });

  expect(() => createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays,
    envelope: 'nip44', retention: 300,
  })).toThrow('retention');
  expect(() => parseConnectorUri(
    `dapp://app.eth/?connect=v1&role=dapp&secret=${secret}&route=tag&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`,
  )).toThrow('route');
});

test('expiry and chain suffix are canonical decimals without leading zeros', () => {
  const base = `connect=v1&role=dapp&secret=${secret}&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`;
  for (const expiry of ['0', '01', '1e9', '0x10', '1.5', ' 100']) {
    expect(() => parseConnectorUri(`dapp://app.eth/?${base}&expiry=${encodeURIComponent(expiry)}`))
      .toThrow('expiry');
  }
  expect(parseConnectorUri(`dapp://app.eth/?${base}&expiry=2000000000`).expiry)
    .toBe(2_000_000_000);
  expect(() => parseConnectorUri(`dapp://app.eth/?${base}&expiry=${'9'.repeat(25)}`))
    .toThrow('expiry');
  for (const authority of ['app.eth:01', 'app.eth:0', 'app.eth:007']) {
    expect(() => parseConnectorUri(`dapp://${authority}/?${base}`)).toThrow('authority');
  }
  expect(parseConnectorUri(`dapp://app.eth:137/?${base}`).chainId).toBe(137);
});

test('unknown and renamed URI parameters are rejected', () => {
  const base = `connect=v1&role=dapp&secret=${secret}&relays=${encodeURIComponent(relays[0]!)}&pubkey=${pubkey}`;
  for (const parameter of ['encrypt=nip44', 'storage=300', 'padding=abcd', 'unknown=1']) {
    expect(() => parseConnectorUri(`dapp://app.eth/?${base}&${parameter}`))
      .toThrow('not supported');
  }
});

test('manifest references require a canonical CIDv1 or bounded relative path', () => {
  const cid = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
  const dagPbCid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const withManifest = (manifest: string, origin?: string) => createConnectorUri({
    scheme: 'dapp', authority: 'app.eth', role: 'dapp', secret, pubkey, relays, manifest,
    ...(origin === undefined ? {} : { origin }),
  });
  expect(parseConnectorUri(withManifest(cid)).manifest).toBe(cid);
  // Only dag-cbor envelopes are referenced; dag-pb and other codecs reject.
  expect(() => withManifest(dagPbCid)).toThrow('manifest');
  expect(() => withManifest('./manifest.cbor')).toThrow('requires origin');
  expect(parseConnectorUri(withManifest('./manifest.cbor', 'https://app.example')).manifest)
    .toBe('./manifest.cbor');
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
  const uri = withManifest('./manifest.cbor', 'https://app.example');
  expect(() => parseConnectorUri(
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
  expect(normalizeRelay('wss://Relay.Example:443')).toBe('wss://relay.example/');
  expect(normalizeRelay('ws://localhost:80/path')).toBe('ws://localhost/path');
  expect(() => normalizeRelay('wss://user:pass@relay.example')).toThrow('relay');
  expect(() => normalizeRelay('https://relay.example')).toThrow('relay');
});

test('accepts the empty-path URI form and a chain suffix', () => {
  const fixedSecret = '22'.repeat(32);
  const key = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const query = `connect=v1&role=dapp&secret=${fixedSecret}&envelope=nip59&relays=wss%3A%2F%2Frelay.example%2F&pubkey=${key}`;
  expect(parseConnectorUri(`dapp://app.eth?${query}`)).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', chainId: 1,
  });
  expect(parseConnectorUri(`dapp://app.eth:5?${query}`)).toMatchObject({
    scheme: 'dapp', authority: 'app.eth', chainId: 5,
  });
  expect(() => parseConnectorUri(`dapp://app.eth/x?${query}`)).toThrow();
});

test('v3 onion relays are accepted; clearnet ws and malformed onion are not', () => {
  const onion = `${'a'.repeat(56)}.onion`;
  expect(normalizeRelay(`ws://${onion}`)).toBe(`ws://${onion}/`);
  expect(normalizeRelay(`wss://${onion}`)).toBe(`wss://${onion}/`);
  expect(() => normalizeRelay(`ws://${'a'.repeat(55)}.onion`)).toThrow('relay');
  expect(() => normalizeRelay('ws://relay.example')).toThrow('relay');
});

test('connect may carry an inline manifest CID and never two references', () => {
  const cid = 'bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrditxatxk6hki';
  const key = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const base = `dapp://${key}/?connect=v1:${cid}&role=wallet&secret=${secret}&relays=wss%3A%2F%2Fa.example`;
  expect(parseConnectorUri(base).manifest).toBe(cid);
  expect(() => parseConnectorUri(`${base}&manifest=${cid}`))
    .toThrow('two manifest');
  expect(() => parseConnectorUri(
    `dapp://${key}/?connect=v1:not-a-cid&role=wallet&secret=${secret}&relays=wss%3A%2F%2Fa.example`,
  )).toThrow('manifest');
  // A valid CID of another codec is not an envelope CID.
  expect(() => parseConnectorUri(
    `dapp://${key}/?connect=v1:bafkreigfh5bftxwq437zoshoqnt64ice5gpp746572eyzhlikgiix4or6y&role=wallet&secret=${secret}&relays=wss%3A%2F%2Fa.example`,
  )).toThrow('manifest');
});

test('manifest paths reject control characters and noncanonical references', () => {
  expect(() => normalizeManifest('./manifest\n.json')).toThrow('manifest path');
  expect(() => normalizeManifest('./manifest%0a.json')).toThrow('manifest path');
});
