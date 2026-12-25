import { utf8Size } from '../common/util.ts';
import { createSecret, isSecret } from './secret.ts';
import {
  MAX_METHODS,
  MAX_RETENTION_SECONDS,
  MAX_URI_BYTES,
  type ConnectorUri,
  type Envelope,
  type SessionScheme,
  type Retention,
} from './types.ts';
import {
  isHex64, isMethodName, normalizePublicKey,
} from './validation.ts';
import { parseAuthority, normalizeOrigin, normalizeRelays } from './uri-authority.ts';
import { parseQuery, singleton, URI_PARAMETERS } from './uri-query.ts';
import { normalizeManifest } from './uri-manifest.ts';
import type { Authority } from './uri-authority.ts';

const SCHEME = /^(dapp|whisper):\/\/([^/?#]+)(?:\/)?(?:\?([^#]*))?$/;

export interface UriOptions {
  scheme: SessionScheme;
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
  envelope?: Envelope;
  retention?: Retention;
}

function parseInlineManifest(values: Map<string, string[]>): string | undefined {
  const connect = singleton(values, 'connect');
  if (connect === 'v1') return undefined;
  if (!connect?.startsWith('v1:')) throw new Error('URI version is invalid');
  const cid = connect.slice(3);
  if (!/^b[a-z2-7]+$/.test(cid)) throw new Error('URI manifest is invalid');
  return normalizeManifest(cid);
}

function parseUriEnvelope(values: Map<string, string[]>): {
  envelope: Envelope; retention: Retention;
} {
  const text = singleton(values, 'envelope') ?? 'nip59';
  if (text !== 'nip59' && text !== 'nip44') throw new Error('envelope is invalid');
  const retentionText = singleton(values, 'retention');
  if (retentionText === undefined) return { envelope: text, retention: 0 };
  if (!/^(0|[1-9][0-9]*)$/.test(retentionText)) throw new Error('retention is invalid');
  const retention = Number(retentionText);
  if (!Number.isSafeInteger(retention) || retention > MAX_RETENTION_SECONDS) {
    throw new Error('retention is invalid');
  }
  if (text === 'nip44' && retention !== 0) throw new Error('direct mode requires retention=0');
  return { envelope: text, retention };
}

function parseUriMethods(values: Map<string, string[]>): string[] {
  const methods = values.get('methods') ?? [];
  if (methods.length > MAX_METHODS || methods.some((item) => !isMethodName(item)) ||
      new Set(methods).size !== methods.length) {
    throw new Error('methods are invalid');
  }
  return methods;
}

function parseUriPubkey(
  parsedAuthority: Authority, values: Map<string, string[]>,
): string | undefined {
  const pubkey = singleton(values, 'pubkey');
  if (parsedAuthority.keyAuthority) {
    if (pubkey !== undefined) throw new Error('URI must not repeat pubkey');
    return undefined;
  }
  if (!pubkey || !isHex64(pubkey)) throw new Error('pubkey is invalid');
  return pubkey;
}

function parseUriOrigin(
  parsedAuthority: Authority, values: Map<string, string[]>,
): string | undefined {
  const text = singleton(values, 'origin');
  if (parsedAuthority.keyAuthority && text !== undefined) {
    throw new Error('key authority must not include origin');
  }
  if (text !== undefined) return normalizeOrigin(text);
  if (parsedAuthority.dns && !parsedAuthority.ens) {
    return `https://${parsedAuthority.authority}`;
  }
  return undefined;
}

function parseUriExpiry(values: Map<string, string[]>): number | undefined {
  const text = singleton(values, 'expiry');
  if (text === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error('expiry is invalid');
  const expiry = Number(text);
  if (!Number.isSafeInteger(expiry)) throw new Error('expiry is invalid');
  if (expiry <= Math.floor(Date.now() / 1000)) throw new Error('invitation has expired');
  return expiry;
}

function parseUriManifest(
  values: Map<string, string[]>, inlineManifest: string | undefined,
): string | undefined {
  const text = singleton(values, 'manifest');
  if (inlineManifest !== undefined && text !== undefined) {
    throw new Error('URI has two manifest references');
  }
  return inlineManifest ?? (text === undefined ? undefined : normalizeManifest(text));
}

export function parseConnectorUri(uri: string): ConnectorUri {
  if (typeof uri !== 'string' || utf8Size(uri) > MAX_URI_BYTES) {
    throw new Error('URI is invalid');
  }
  const match = SCHEME.exec(uri);
  if (!match) throw new Error('URI is invalid');
  const scheme = match[1] as SessionScheme;
  const parsedAuthority = parseAuthority(match[2]!);
  const values = parseQuery(match[3] ?? '');
  const inlineManifest = parseInlineManifest(values);
  if (values.has('route')) throw new Error('route tag is not supported');
  for (const name of values.keys()) {
    if (!URI_PARAMETERS.has(name)) {
      throw new Error(`URI parameter is not supported: ${name}`);
    }
  }
  const { envelope, retention } = parseUriEnvelope(values);
  const role = singleton(values, 'role');
  if (!role || utf8Size(role) > 128) throw new Error('role is invalid');
  const secret = singleton(values, 'secret');
  if (!secret || !isSecret(secret)) throw new Error('secret is invalid');
  const relays = normalizeRelays(values.get('relays') ?? []);
  const methods = parseUriMethods(values);
  const pubkey = parseUriPubkey(parsedAuthority, values);
  const origin = parseUriOrigin(parsedAuthority, values);
  const expiry = parseUriExpiry(values);
  const manifest = parseUriManifest(values, inlineManifest);
  if (manifest?.startsWith('./') && origin === undefined) {
    throw new Error('manifest relative path requires origin');
  }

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

function normalizeCreateSecret(value: string | undefined): string {
  const secret = value ?? createSecret();
  if (!isSecret(secret)) throw new Error('secret is invalid');
  return secret;
}

function resolveCreatePubkey(
  parsed: Authority, options: Pick<UriOptions, 'pubkey' | 'origin'>,
): string | undefined {
  if (parsed.keyAuthority) {
    if (options.pubkey !== undefined) throw new Error('URI must not repeat pubkey');
    if (options.origin !== undefined) throw new Error('key authority must not include origin');
    return undefined;
  }
  if (options.pubkey === undefined) throw new Error('pubkey is invalid');
  return normalizePublicKey(options.pubkey);
}

function resolveCreateOrigin(
  parsed: Authority, origin: string | undefined,
): string | undefined {
  if (origin !== undefined) return normalizeOrigin(origin);
  if (parsed.dns && !parsed.ens) return `https://${parsed.authority}`;
  return undefined;
}

function resolveCreateEnvelope(options: Pick<UriOptions, 'envelope' | 'retention'>): {
  envelope: Envelope; retention: Retention;
} {
  const envelope = options.envelope ?? 'nip59';
  if (envelope !== 'nip59' && envelope !== 'nip44') throw new Error('envelope is invalid');
  const retention = options.retention ?? 0;
  if (!Number.isSafeInteger(retention) || retention < 0 ||
      retention > MAX_RETENTION_SECONDS) {
    throw new Error('retention is invalid');
  }
  if (envelope === 'nip44' && retention !== 0) {
    throw new Error('direct mode requires retention=0');
  }
  return { envelope, retention };
}

function encodeUriParams(params: Array<[string, string]>): string {
  return params.map(([name, value]) =>
    `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&');
}

export function createConnectorUri(options: UriOptions): string {
  if (options.scheme !== 'dapp' && options.scheme !== 'whisper') {
    throw new Error('scheme is invalid');
  }
  const parsed = parseAuthority(options.authority);
  if (parsed.chainId !== 1 || options.authority.includes(':')) {
    if (options.chainId !== undefined && options.chainId !== parsed.chainId) {
      throw new Error('chain ID is invalid');
    }
  }
  const chainId = options.chainId ?? parsed.chainId;
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('chain ID is invalid');
  if (!options.role || utf8Size(options.role) > 128) throw new Error('role is invalid');
  const secret = normalizeCreateSecret(options.secret);
  const pubkey = resolveCreatePubkey(parsed, options);
  const methods = options.methods ?? [];
  if (methods.length > MAX_METHODS || methods.some((item) => !isMethodName(item)) ||
      new Set(methods).size !== methods.length) {
    throw new Error('methods are invalid');
  }
  const origin = resolveCreateOrigin(parsed, options.origin);
  if (options.expiry !== undefined &&
      (!Number.isSafeInteger(options.expiry) || options.expiry < 1)) {
    throw new Error('expiry is invalid');
  }
  const { envelope, retention } = resolveCreateEnvelope(options);
  const manifest = options.manifest === undefined ? undefined : normalizeManifest(options.manifest);
  if (manifest?.startsWith('./') && origin === undefined) {
    throw new Error('manifest relative path requires origin');
  }

  const params: Array<[string, string]> = [
    ['connect', 'v1'],
    ['role', options.role],
    ['secret', secret],
    ['envelope', envelope],
  ];
  if (retention > 0) params.push(['retention', String(retention)]);
  for (const relay of normalizeRelays(options.relays)) params.push(['relays', relay]);
  if (!parsed.keyAuthority) params.push(['pubkey', pubkey!]);
  if (origin !== undefined) params.push(['origin', origin]);
  for (const method of [...methods].sort()) params.push(['methods', method]);
  if (manifest !== undefined) params.push(['manifest', manifest]);
  if (options.expiry !== undefined) params.push(['expiry', String(options.expiry)]);

  const authority = `${options.scheme}://${parsed.authority}${chainId === 1 ? '' : `:${chainId}`}`;
  const uri = `${authority}/?${encodeUriParams(params)}`;
  if (utf8Size(uri) > MAX_URI_BYTES) throw new Error('URI is too large');
  return uri;
}

export function isConnectorUri(uri: string): boolean {
  try { parseConnectorUri(uri); return true; } catch { return false; }
}



export { parseAuthority, normalizeRelay, normalizeRelays, normalizeOrigin } from './uri-authority.ts';
export type { Authority } from './uri-authority.ts';
export { normalizeManifest } from './uri-manifest.ts';
export { URI_PARAMETERS, parseQuery, singleton } from './uri-query.ts';
