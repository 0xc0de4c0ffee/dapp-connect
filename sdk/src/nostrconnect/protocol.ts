/** Standard NIP-46 wire types, parsers, and connection pointers. */

import type { ClientMetadata } from 'nostr-tools/nip46';
import type { Event } from 'nostr-tools';
import { HEX_32, MAX_JSON_BYTES, MAX_PARAM_BYTES } from 'dapp-connect/shared';
import { utf8Size } from 'dapp-connect/shared';

export type { ClientMetadata };

export interface BunkerPointer {
  kind: 'bunker';
  scheme: 'bunker';
  relays: string[];
  remoteSignerPubkey: string;
  secret?: string;
}
export interface NostrConnectPointer {
  kind: 'nostrconnect';
  scheme: 'nostrconnect';
  relays: string[];
  clientPubkey: string;
  secret: string;
  permissions: string[];
  metadata?: ClientMetadata;
}
export type ConnectionPointer = BunkerPointer | NostrConnectPointer;
export interface ConnectionState {
  status: 'active' | 'closed';
  clientPubkey: string;
  remoteSignerPubkey: string;
  relays: string[];
  permissions: string[];
  metadata?: ClientMetadata;
}

export interface Nip46Request { id: string; method: string; params: string[] }
export interface Nip46Response { id: string; result?: string; error?: string }

/**
 * NIP-40 expiration, mirroring `nostr-tools`' `nip40.isEventExpired`. Published
 * `nostr-tools` versions (2.25–2.26) ship `nip40.js` but omit `./nip40` from the
 * package `exports` map and the root barrel, so it cannot be imported by specifier.
 * Same semantics: first `expiration` tag, `parseInt` Unix seconds; optional clock.
 */
export function isExpiredEvent(
  event: Pick<Event, 'tags'>,
  now = Math.floor(Date.now() / 1_000),
): boolean {
  const tag = event.tags.find(([name]) => name === 'expiration');
  if (!tag) return false;
  const expires = Number.parseInt(tag[1] as string, 10);
  return Number.isFinite(expires) && expires <= now;
}

export function relayList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) throw new Error('Relays are invalid');
  return [...new Set(value.map((item) => {
    if (typeof item !== 'string') throw new Error('Relay is invalid');
    const url = new URL(item);
    if ((url.protocol !== 'ws:' && url.protocol !== 'wss:') || url.username || url.password) {
      throw new Error('Relay must be a ws:// or wss:// URL');
    }
    return url.toString();
  }))];
}

export function permissionList(value: unknown): string[] {
  if (value === undefined || value === '') return [];
  if (!Array.isArray(value) && typeof value !== 'string') throw new Error('Permissions are invalid');
  const list = Array.isArray(value) ? value : value.split(',');
  if (list.length > 64 || list.some((item) =>
    typeof item !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:/-]{0,127}$/.test(item))) {
    throw new Error('Permissions are invalid');
  }
  return [...new Set(list)].sort();
}

export function parseSecret(value: unknown, required: boolean): string | undefined {
  if (value === null || value === undefined || value === '') {
    if (required) throw new Error('Secret is required');
    return undefined;
  }
  if (typeof value !== 'string' || value.length > 256 || /\s/.test(value)) {
    throw new Error('Secret is invalid');
  }
  return value;
}

export function parseMetadata(value: unknown): ClientMetadata | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Client metadata is invalid');
  }
  const result: ClientMetadata = {};
  for (const key of ['name', 'url', 'image'] as const) {
    const item = (parsed as Record<string, unknown>)[key];
    if (item !== undefined) {
      if (typeof item !== 'string' || item.length > 2_048) throw new Error('Client metadata is invalid');
      if (key !== 'name') {
        const url = new URL(item);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
          throw new Error('Client metadata URL must be http(s)');
        }
      }
      result[key] = item;
    }
  }
  return result;
}

const REQUEST_KEYS = new Set(['id', 'method', 'params']);
const RESPONSE_KEYS = new Set(['id', 'result', 'error']);

export function parseRequest(
  payload: string,
  maxJsonBytes = MAX_JSON_BYTES,
  maxParamBytes = MAX_PARAM_BYTES,
): Nip46Request {
  if (utf8Size(payload) > maxJsonBytes) throw new Error('NIP-46 payload is too large');
  const value = JSON.parse(payload);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !REQUEST_KEYS.has(key)) ||
      typeof value.id !== 'string' || !value.id || value.id.length > 128 ||
      typeof value.method !== 'string' || !value.method || value.method.length > 128 ||
      !Array.isArray(value.params) || value.params.length > 16 ||
      value.params.some((param: unknown) => typeof param !== 'string' || utf8Size(param) > maxParamBytes)) {
    throw new Error('NIP-46 request is invalid');
  }
  return { id: value.id, method: value.method, params: [...value.params] };
}

export function parseResponse(payload: string, maxJsonBytes = MAX_JSON_BYTES): Nip46Response {
  if (utf8Size(payload) > maxJsonBytes) throw new Error('NIP-46 payload is too large');
  const value = JSON.parse(payload);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !RESPONSE_KEYS.has(key)) ||
      typeof value.id !== 'string' || !value.id || value.id.length > 128) {
    throw new Error('NIP-46 response is invalid');
  }
  const hasResult = Object.hasOwn(value, 'result');
  const hasError = Object.hasOwn(value, 'error');
  if ((!hasResult && !hasError) ||
      (hasResult && typeof value.result !== 'string') ||
      (hasError && typeof value.error !== 'string')) {
    throw new Error('NIP-46 response is invalid');
  }
  return {
    id: value.id,
    ...(hasResult ? { result: value.result as string } : {}),
    ...(hasError ? { error: value.error as string } : {}),
  };
}
