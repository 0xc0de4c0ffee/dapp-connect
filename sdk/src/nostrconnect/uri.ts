import { getPublicKey } from 'nostr-tools';
import { BUNKER_REGEX, createNostrConnectURI, toBunkerURL } from 'nostr-tools/nip46';
import { HEX_32, MAX_URI_LENGTH } from 'dapp-connect/shared';
import { randomId } from 'dapp-connect/shared';
import {
  parseMetadata,
  parseSecret,
  permissionList,
  relayList,
  type ClientMetadata,
  type ConnectionPointer,
} from './protocol.ts';

function serialize(url: URL): string {
  const uri = url.toString();
  if (uri.length > MAX_URI_LENGTH) throw new Error('Connection URI is too large');
  return uri;
}

export function createBunkerUri(options: {
  remoteSignerSecretKey: Uint8Array;
  relays: string[];
  secret?: string;
}): string {
  const secret = parseSecret(options.secret, false);
  const url = new URL(toBunkerURL({
    pubkey: getPublicKey(options.remoteSignerSecretKey),
    relays: relayList(options.relays),
    secret: secret ?? null,
  }));
  return serialize(url);
}

export function createNostrConnectUri(options: {
  clientSecretKey: Uint8Array;
  relays: string[];
  secret?: string;
  permissions?: string[];
  metadata?: ClientMetadata;
}): string {
  const meta = parseMetadata(options.metadata);
  const url = new URL(createNostrConnectURI({
    clientPubkey: getPublicKey(options.clientSecretKey),
    relays: relayList(options.relays),
    secret: parseSecret(options.secret ?? randomId(), true)!,
    perms: permissionList(options.permissions),
    ...(meta?.name !== undefined ? { name: meta.name } : {}),
    ...(meta?.url !== undefined ? { url: meta.url } : {}),
    ...(meta?.image !== undefined ? { image: meta.image } : {}),
  }));
  return serialize(url);
}

function single(url: URL, name: string): string | null {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw new Error(`Connection URI has duplicate ${name}`);
  return values[0] ?? null;
}

export function parseConnectionPointer(uri: string): ConnectionPointer {
  if (typeof uri !== 'string') throw new Error('Connection URI is invalid');
  if (uri.length > MAX_URI_LENGTH) throw new Error('Connection URI is too large');
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new Error('Connection URI is invalid');
  }
  if (!HEX_32.test(url.hostname) ||
      !['bunker:', 'nostrconnect:'].includes(url.protocol) ||
      (url.protocol === 'bunker:' && !BUNKER_REGEX.test(uri))) {
    throw new Error('Connection URI is invalid');
  }
  const relays = relayList(url.searchParams.getAll('relay'));
  if (url.protocol === 'bunker:') {
    const value = parseSecret(single(url, 'secret'), false);
    return {
      kind: 'bunker',
      scheme: 'bunker',
      remoteSignerPubkey: url.hostname,
      relays,
      ...(value ? { secret: value } : {}),
    };
  }
  const meta = parseMetadata({
    name: single(url, 'name') ?? undefined,
    url: single(url, 'url') ?? undefined,
    image: single(url, 'image') ?? undefined,
  });
  return {
    kind: 'nostrconnect',
    scheme: 'nostrconnect',
    clientPubkey: url.hostname,
    relays,
    secret: parseSecret(single(url, 'secret'), true)!,
    permissions: permissionList(single(url, 'perms') ?? undefined),
    ...(meta ? { metadata: meta } : {}),
  };
}
