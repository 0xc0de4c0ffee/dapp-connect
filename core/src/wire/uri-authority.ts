/** Connector URI authority, origin, and relay URL validation. */

import { normalizeURL } from 'nostr-tools/utils';
import { isHex128, isHex64 } from './validation.ts';

const DNS = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface Authority {
  authority: string;
  chainId: number;
  keyAuthority: boolean;
  dns: boolean;
  ens: boolean;
}

function onion(host: string): boolean {
  return /^[a-z2-7]{56}\.onion$/.test(host.toLowerCase());
}

function loopback(host: string): boolean {
  const value = host.toLowerCase();
  if (value === 'localhost' || value.endsWith('.localhost') || value === '[::1]') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(value) && value.split('.').every((part) => Number(part) <= 255);
}

export function normalizeRelay(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('relay is invalid'); }
  if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') ||
      url.username || url.password || url.search || url.hash ||
      (url.protocol === 'ws:' && !loopback(url.hostname) && !onion(url.hostname))) {
    throw new Error('relay is invalid');
  }
  return normalizeURL(value);
}

export function normalizeRelays(values: readonly string[]): string[] {
  if (!values.length || values.length > 8) throw new Error('relays are invalid');
  const relays = values.map(normalizeRelay);
  if (new Set(relays).size !== relays.length) throw new Error('relays are invalid');
  return relays.sort();
}

function normalizeOriginParts(value: string): { origin: string; host: string } {
  const textual = value.includes('://') ? value : `https://${value}`;
  let url: URL;
  try { url = new URL(textual); } catch { throw new Error('origin is invalid'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.pathname !== '' && url.pathname !== '/') ||
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname || !DNS.test(url.hostname)) {
    throw new Error('origin is invalid');
  }
  if (url.protocol === 'http:' && !loopback(url.hostname)) {
    throw new Error('origin must use HTTPS');
  }
  url.pathname = '';
  url.hostname = url.hostname.toLowerCase();
  return { origin: url.toString().replace(/\/$/, ''), host: url.hostname };
}

export function normalizeOrigin(value: string): string {
  return normalizeOriginParts(value).origin;
}

export function parseAuthority(value: string): Authority {
  const separator = value.lastIndexOf(':');
  const hasChain = separator > 0 && /^[1-9][0-9]{0,19}$/.test(value.slice(separator + 1));
  const authority = hasChain ? value.slice(0, separator) : value;
  const chainId = hasChain ? Number(value.slice(separator + 1)) : 1;
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error('chain ID is invalid');
  if (isHex64(authority) || isHex128(authority)) {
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
  throw new Error('authority is invalid');
}

