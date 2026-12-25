import { normalizeManifest } from 'dapp-connect/ercx';
import { isLoopback } from './loopback.ts';
import { MANIFEST_LIMITS } from './model.ts';

/**
 * Application-binding principal established by discovery. Authorization is
 * never included; a manifest only supplies metadata.
 */
export type ManifestBinding =
  | { kind: 'none' }
  | { kind: 'origin'; origin: string };

export type ManifestMechanism = 'explicit-cid' | 'explicit-path';

interface LocationBase {
  mechanism: ManifestMechanism;
  binding: ManifestBinding;
}

export interface ManifestCidLocation extends LocationBase {
  kind: 'cid';
  cid: string;
}

export interface ManifestHttpLocation extends LocationBase {
  kind: 'http';
  url: string;
}

export type ManifestLocation = ManifestCidLocation | ManifestHttpLocation;

/**
 * Explicit manifest inputs only. Name resolution (well-known paths, ENS text
 * records) is host-owned policy and never an implicit fallback here.
 */
export interface ManifestDiscoveryInput {
  /** Connector origin, e.g. `https://app.example`; required for relative paths. */
  connectorOrigin?: string;
  /** Already percent-decoded `manifest` value, e.g. from `parseConnectorUri`. */
  manifest?: string;
}

function fail(message: string): never {
  throw new Error(message);
}

function normalizeOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('Manifest connector origin is invalid');
  }
  if (url.username || url.password || url.search || url.hash) fail('Manifest connector origin is invalid');
  if (url.pathname !== '/' && url.pathname !== '') fail('Manifest connector origin is invalid');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    fail('Manifest connector origin must use HTTPS or loopback HTTP');
  }
  return url.origin;
}

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function traversalSafe(pathname: string): boolean {
  const segments = pathname.split('/');
  for (const segment of segments) {
    if (segment === '..') return false;
  }
  return true;
}

function explicitLocation(
  value: string,
  connectorOrigin: string | undefined,
): ManifestCidLocation | ManifestHttpLocation {
  // The URI parser already percent-decoded the parameter exactly once.
  if (typeof value !== 'string' || value.length === 0 ||
      value.length > MANIFEST_LIMITS.urlBytes || hasControl(value)) {
    fail('Manifest parameter is invalid');
  }
  // Core validation: canonical base32 CIDv1 dag-cbor or a bounded `./` path.
  const decoded = normalizeManifest(value);
  if (!decoded.startsWith('./')) {
    return { kind: 'cid', cid: decoded, mechanism: 'explicit-cid', binding: { kind: 'none' } };
  }
  if (connectorOrigin === undefined) fail('Manifest relative path requires a connector origin');

  let url: URL;
  try {
    url = new URL(decoded, `${connectorOrigin}/`);
  } catch {
    fail('Manifest path is invalid');
  }
  if (url.origin !== connectorOrigin) fail('Manifest path must remain same-origin');
  if (url.username || url.password || url.search || url.hash) fail('Manifest path is invalid');
  if (!traversalSafe(url.pathname)) fail('Manifest path must not contain ..');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    fail('Manifest path must use HTTPS or loopback HTTP');
  }
  return {
    kind: 'http',
    url: url.href,
    mechanism: 'explicit-path',
    binding: { kind: 'origin', origin: connectorOrigin },
  };
}

export async function discoverManifest(input: ManifestDiscoveryInput): Promise<ManifestLocation> {
  if (typeof input.manifest !== 'string' || input.manifest.length === 0) {
    fail('Manifest reference is required');
  }
  const connectorOrigin = input.connectorOrigin === undefined
    ? undefined
    : normalizeOrigin(input.connectorOrigin);
  return explicitLocation(input.manifest, connectorOrigin);
}
