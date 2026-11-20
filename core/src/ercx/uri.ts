import { normalizeURL } from 'nostr-tools/utils';
import { utf8Size } from '../common/util.ts';
import { createErcXSecret, isErcXSecret } from './secret.ts';
import {
  ERC_X_MAX_METHODS,
  ERC_X_MAX_RETENTION_SECONDS,
  ERC_X_MAX_URI_BYTES,
  type ErcXConnectorUri,
  type ErcXEnvelope,
  type ErcXScheme,
  type ErcXRetention,
} from './types.ts';
import {
  isErcXHex64, isErcXMethodName, normalizeErcXPublicKey,
} from './validation.ts';

const SCHEME = /^(web3|dapp|whisper):\/\/([^/?#]+)(?:\/)?(?:\?([^#]*))?$/;

export interface ErcXUriOptions {
  scheme: ErcXScheme;
  authority: string;
  chainId?: number;
  role: string;
  secret?: string;
  relays: string[];
  pubkey?: string;
  origin?: string;
  methods?: string[];
  manifest?: string;
  expiry?: number;
  envelope?: ErcXEnvelope;
  retention?: ErcXRetention;
}

export function parseErcXConnectorUri(uri: string): ErcXConnectorUri {
  if (typeof uri !== 'string' || utf8Size(uri) > ERC_X_MAX_URI_BYTES) {
    throw new Error('ERC-X URI is invalid');
  }
  const match = SCHEME.exec(uri);
  if (!match) throw new Error('ERC-X URI is invalid');
  const scheme = match[1] as ErcXScheme;
  const parsedAuthority = parseAuthority(match[2]!);
  const values = parseQuery(match[3] ?? '');

  const connect = singleton(values, 'connect');
  if (connect !== 'v1') throw new Error('ERC-X URI version is invalid');
  if (values.has('route')) throw new Error('ERC-X route tag is not supported');
  for (const name of values.keys()) {
    if (!URI_PARAMETERS.has(name)) {
      throw new Error(`ERC-X URI parameter is not supported: ${name}`);
    }
  }
  const envelopeText = singleton(values, 'envelope') ?? 'nip59';
  if (envelopeText !== 'nip59' && envelopeText !== 'nip44') {
    throw new Error('ERC-X envelope is invalid');
  }
  const envelope = envelopeText as ErcXEnvelope;
  const retentionText = singleton(values, 'retention');
  let retention = 0;
  if (retentionText !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(retentionText)) {
      throw new Error('ERC-X retention is invalid');
    }
    retention = Number(retentionText);
    if (!Number.isSafeInteger(retention) || retention > ERC_X_MAX_RETENTION_SECONDS) {
      throw new Error('ERC-X retention is invalid');
    }
    if (envelope === 'nip44' && retention !== 0) {
      throw new Error('ERC-X direct mode requires retention=0');
    }
  }

  const role = singleton(values, 'role');
  if (!role || utf8Size(role) > 128) throw new Error('ERC-X role is invalid');
  const secret = singleton(values, 'secret');
  if (!secret || !isErcXSecret(secret)) {
    throw new Error('ERC-X secret is invalid');
  }

  const relays = normalizeErcXRelays(values.get('relays') ?? []);
  const methods = values.get('methods') ?? [];
  if (methods.length > ERC_X_MAX_METHODS || methods.some((item) => !isErcXMethodName(item)) ||
      new Set(methods).size !== methods.length) {
    throw new Error('ERC-X methods are invalid');
  }

  const pubkey = singleton(values, 'pubkey');
  if (parsedAuthority.keyAuthority) {
    if (pubkey !== undefined) throw new Error('ERC-X URI must not repeat pubkey');
  } else if (!pubkey || !isErcXHex64(pubkey)) {
    throw new Error('ERC-X pubkey is invalid');
  }

  const originText = singleton(values, 'origin');
  let origin: string | undefined;
  if (parsedAuthority.keyAuthority && originText !== undefined) {
    throw new Error('ERC-X key authority must not include origin');
  }
  if (originText !== undefined) {
    origin = normalizeErcXOrigin(originText);
  } else if (parsedAuthority.dns && !parsedAuthority.ens) {
    origin = `https://${parsedAuthority.authority}`;
  }

  const expiryText = singleton(values, 'expiry');
  if (expiryText !== undefined && !/^[1-9][0-9]*$/.test(expiryText)) {
    throw new Error('ERC-X expiry is invalid');
  }
  const expiry = expiryText === undefined ? undefined : Number(expiryText);
  if (expiry !== undefined && !Number.isSafeInteger(expiry)) {
    throw new Error('ERC-X expiry is invalid');
  }
  if (scheme !== 'web3' && expiry !== undefined &&
      expiry <= Math.floor(Date.now() / 1000)) {
    throw new Error('ERC-X invitation has expired');
  }
  const manifestText = singleton(values, 'manifest');
  const manifest = manifestText === undefined ? undefined : normalizeErcXManifest(manifestText);

  return {
    scheme,
    authority: parsedAuthority.authority,
    chainId: parsedAuthority.chainId,
    role,
    secret,
    relays,
    envelope,
    retention,
    ...(pubkey !== undefined ? { pubkey } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(methods.length ? { methods: methods.sort() } : {}),
    ...(manifest !== undefined ? { manifest } : {}),
    ...(expiry !== undefined ? { expiry } : {}),
  };
}

export function createErcXConnectorUri(options: ErcXUriOptions): string {
  if (options.scheme !== 'web3' && options.scheme !== 'dapp' && options.scheme !== 'whisper') {
    throw new Error('ERC-X scheme is invalid');
  }
  const parsed = parseAuthority(options.authority);
  if (parsed.chainId !== 1 || options.authority.includes(':')) {
    if (options.chainId !== undefined && options.chainId !== parsed.chainId) {
      throw new Error('ERC-X chain ID is invalid');
    }
  }
  const chainId = options.chainId ?? parsed.chainId;
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('ERC-X chain ID is invalid');
  if (!options.role || utf8Size(options.role) > 128) throw new Error('ERC-X role is invalid');

  const providedSecret = options.secret;
  const secret = providedSecret ?? createErcXSecret();
  if (!isErcXSecret(secret)) {
    throw new Error('ERC-X secret is invalid');
  }

  const pubkey = parsed.keyAuthority
    ? undefined
    : options.pubkey === undefined
      ? undefined
      : normalizeErcXPublicKey(options.pubkey);
  if (parsed.keyAuthority) {
    if (options.pubkey !== undefined) throw new Error('ERC-X URI must not repeat pubkey');
    if (options.origin !== undefined) throw new Error('ERC-X key authority must not include origin');
  } else if (!pubkey) {
    throw new Error('ERC-X pubkey is invalid');
  }

  const methods = options.methods ?? [];
  if (methods.length > ERC_X_MAX_METHODS || methods.some((item) => !isErcXMethodName(item)) ||
      new Set(methods).size !== methods.length) {
    throw new Error('ERC-X methods are invalid');
  }

  let origin: string | undefined;
  if (options.origin !== undefined) origin = normalizeErcXOrigin(options.origin);
  else if (parsed.dns && !parsed.ens) origin = `https://${parsed.authority}`;

  if (options.expiry !== undefined &&
      (!Number.isSafeInteger(options.expiry) || options.expiry < 1)) {
    throw new Error('ERC-X expiry is invalid');
  }
  const envelope = options.envelope ?? 'nip59';
  if (envelope !== 'nip59' && envelope !== 'nip44') {
    throw new Error('ERC-X envelope is invalid');
  }
  const retention = options.retention ?? 0;
  if (!Number.isSafeInteger(retention) || retention < 0 ||
      retention > ERC_X_MAX_RETENTION_SECONDS) {
    throw new Error('ERC-X retention is invalid');
  }
  if (envelope === 'nip44' && retention !== 0) {
    throw new Error('ERC-X direct mode requires retention=0');
  }
  const manifest = options.manifest === undefined ? undefined : normalizeErcXManifest(options.manifest);

  const params: Array<[string, string]> = [
    ['connect', 'v1'],
    ['role', options.role],
    ['secret', secret],
    ['envelope', envelope],
  ];
  if (retention > 0) params.push(['retention', String(retention)]);
  for (const relay of normalizeErcXRelays(options.relays)) params.push(['relays', relay]);
  if (!parsed.keyAuthority) params.push(['pubkey', pubkey!]);
  if (origin !== undefined) params.push(['origin', origin]);
  for (const method of [...methods].sort()) params.push(['methods', method]);
  if (manifest !== undefined) params.push(['manifest', manifest]);
  if (options.expiry !== undefined) params.push(['expiry', String(options.expiry)]);

  const encoded = params.map(([name, value]) =>
    `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&');
  const authority = `${options.scheme}://${parsed.authority}${chainId === 1 ? '' : `:${chainId}`}`;
  const uri = `${authority}/?${encoded}`;
  if (utf8Size(uri) > ERC_X_MAX_URI_BYTES) throw new Error('ERC-X URI is too large');
  return uri;
}

export function isErcXConnectorUri(uri: string): boolean {
  try { parseErcXConnectorUri(uri); return true; } catch { return false; }
}

export function parseErcXChain(uri: ErcXConnectorUri, value: unknown): number {
  if (value === undefined) return uri.chainId;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)) {
    const parsed = Number.parseInt(value.slice(2), 16);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  throw new Error('ERC-X chain ID is invalid');
}

const DNS = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface ErcXAuthority {
  authority: string;
  chainId: number;
  keyAuthority: boolean;
  dns: boolean;
  ens: boolean;
}

function loopback(host: string): boolean {
  const value = host.toLowerCase();
  if (value === 'localhost' || value.endsWith('.localhost') || value === '[::1]') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(value) && value.split('.').every((part) => Number(part) <= 255);
}

export function normalizeErcXRelay(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('ERC-X relay is invalid'); }
  if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') ||
      url.username || url.password || url.search || url.hash ||
      (url.protocol === 'ws:' && !loopback(url.hostname))) {
    throw new Error('ERC-X relay is invalid');
  }
  return normalizeURL(value);
}

export function normalizeErcXRelays(values: readonly string[]): string[] {
  if (!values.length || values.length > 8) throw new Error('ERC-X relays are invalid');
  const relays = values.map(normalizeErcXRelay);
  if (new Set(relays).size !== relays.length) throw new Error('ERC-X relays are invalid');
  return relays.sort();
}

function normalizeOrigin(value: string): { origin: string; host: string } {
  const textual = value.includes('://') ? value : `https://${value}`;
  let url: URL;
  try { url = new URL(textual); } catch { throw new Error('ERC-X origin is invalid'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.pathname !== '' && url.pathname !== '/') ||
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname || !DNS.test(url.hostname)) {
    throw new Error('ERC-X origin is invalid');
  }
  if (url.protocol === 'http:' && !loopback(url.hostname)) {
    throw new Error('ERC-X origin must use HTTPS');
  }
  url.pathname = '';
  url.hostname = url.hostname.toLowerCase();
  return { origin: url.toString().replace(/\/$/, ''), host: url.hostname };
}

export function normalizeErcXOrigin(value: string): string {
  return normalizeOrigin(value).origin;
}

export function parseAuthority(value: string): ErcXAuthority {
  const separator = value.lastIndexOf(':');
  const hasChain = separator > 0 && /^[1-9][0-9]{0,19}$/.test(value.slice(separator + 1));
  const authority = hasChain ? value.slice(0, separator) : value;
  const chainId = hasChain ? Number(value.slice(separator + 1)) : 1;
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('ERC-X chain ID is invalid');
  if (isErcXHex64(authority)) {
    return { authority, chainId, keyAuthority: true, dns: false, ens: false };
  }
  if (ADDRESS.test(authority)) {
    return { authority, chainId, keyAuthority: false, dns: false, ens: false };
  }
  if (DNS.test(authority.toLowerCase())) {
    const name = authority.toLowerCase();
    return {
      authority: name, chainId, keyAuthority: false, dns: true,
      ens: /\.(?:eth|wei|gwei)$/.test(name),
    };
  }
  throw new Error('ERC-X authority is invalid');
}

const CID_BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const CID_DAG_CBOR = 0x71;
const CID_SHA2_256 = 0x12;

function readVarint(bytes: Uint8Array, offset: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < bytes.length) {
    const byte = bytes[index++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) throw new Error('ERC-X manifest reference is invalid');
    if ((byte & 0x80) === 0) {
      if (shift > 0 && byte === 0) throw new Error('ERC-X manifest reference is invalid');
      return { value, offset: index };
    }
    shift += 7;
    if (shift > 49) throw new Error('ERC-X manifest reference is invalid');
  }
  throw new Error('ERC-X manifest reference is invalid');
}

/** Validate a canonical base32 CIDv1 dag-cbor reference with a sha2-256 digest. */
function validManifestCid(value: string): boolean {
  if (!value.startsWith('b')) return false;
  const body = value.slice(1);
  if (!body) return false;
  let bits = 0;
  let accumulator = 0;
  const bytes: number[] = [];
  for (const character of body) {
    const digit = CID_BASE32.indexOf(character);
    if (digit < 0) return false;
    accumulator = (accumulator << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bytes.push((accumulator >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits >= 5 || (accumulator & ((1 << bits) - 1)) !== 0) return false;
  const binary = Uint8Array.from(bytes);
  try {
    const version = readVarint(binary, 0);
    if (version.value !== 1) return false;
    const codec = readVarint(binary, version.offset);
    if (codec.value !== CID_DAG_CBOR) return false;
    const hash = readVarint(binary, codec.offset);
    if (hash.value !== CID_SHA2_256) return false;
    const length = readVarint(binary, hash.offset);
    return length.value === 32 && binary.length === length.offset + 32;
  } catch {
    return false;
  }
}

export function normalizeErcXManifest(value: string): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('ERC-X manifest reference is invalid');
  }
  if (value.startsWith('./')) {
    const path = value.slice(2);
    const segments = path.split('/');
    // The URI query is decoded once before this check. A remaining percent
    // escape can be decoded again by a URL/gateway and change path segments.
    if (!path || path.includes('%') || path.includes('..') ||
        path.includes('?') || path.includes('#') ||
        path.includes('\\') || path.startsWith('/') ||
        segments.some((segment) => !segment || segment === '.')) {
      throw new Error('ERC-X manifest path is invalid');
    }
    return value;
  }
  if (validManifestCid(value)) return value;
  throw new Error('ERC-X manifest reference is invalid');
}

export const URI_PARAMETERS = new Set([
  'connect', 'role', 'secret', 'expiry', 'envelope', 'retention',
  'relays', 'pubkey', 'origin', 'methods', 'manifest',
]);

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { throw new Error('ERC-X URI encoding is invalid'); }
}

export function parseQuery(input: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!input) return result;
  for (const part of input.split('&')) {
    if (!part) throw new Error('ERC-X URI query is invalid');
    const index = part.indexOf('=');
    const name = decode(index < 0 ? part : part.slice(0, index));
    const value = decode(index < 0 ? '' : part.slice(index + 1));
    if (!name || !value) throw new Error('ERC-X URI query is invalid');
    const values = result.get(name) ?? [];
    values.push(value);
    result.set(name, values);
  }
  return result;
}

export function singleton(values: Map<string, string[]>, name: string): string | undefined {
  const list = values.get(name);
  if (!list) return undefined;
  if (list.length !== 1) throw new Error(`ERC-X URI has duplicate ${name}`);
  return list[0];
}
