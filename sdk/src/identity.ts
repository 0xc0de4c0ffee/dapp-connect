import { NIP05_REGEX } from 'nostr-tools/nip05';

/**
 * Pure identity/naming helpers. No network, no resolution: fetching a NIP-05
 * document or resolving ENS/.wei/.gwei names is application-side.
 */

export interface Nip05Identifier {
  local: string;
  domain: string;
}

const LOCAL_PART = /^[a-z0-9\-_.]{1,64}$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseNip05(value: string): Nip05Identifier {
  if (typeof value !== 'string' || value.length > 320 || !value.includes('@')) {
    throw new Error('NIP-05 identifier is invalid');
  }
  const match = NIP05_REGEX.exec(value);
  if (!match || match[1] === undefined) throw new Error('NIP-05 identifier is invalid');
  const local = match[1];
  const domain = match[2]!.toLowerCase();
  if (!LOCAL_PART.test(local) || !DOMAIN.test(domain)) throw new Error('NIP-05 identifier is invalid');
  return { local, domain };
}

export function nip05Url(identifier: Nip05Identifier): string {
  const { local, domain } = parseNip05(`${identifier.local}@${identifier.domain}`);
  return `https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(local)}`;
}

export function isEthName(value: string): boolean {
  if (typeof value !== 'string' || value.length > 255 || !value.endsWith('.eth')) return false;
  const labels = value.slice(0, -4).split('.');
  return labels.length >= 1 && labels.every((label) => LABEL.test(label));
}

export function isWeiName(value: string): boolean {
  return nameWithSuffix(value, '.wei');
}

export function isGweiName(value: string): boolean {
  return nameWithSuffix(value, '.gwei');
}

function nameWithSuffix(value: string, suffix: string): boolean {
  if (typeof value !== 'string' || !value.endsWith(suffix)) return false;
  return LABEL.test(value.slice(0, -suffix.length));
}
