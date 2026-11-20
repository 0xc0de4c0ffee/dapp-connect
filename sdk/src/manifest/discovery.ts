import { normalizeErcXManifest } from 'dapp-connect/ercx';
import { canonicalCid } from './codec.ts';
import { isLoopback } from './loopback.ts';
import { MANIFEST_LIMITS } from './model.ts';
import { normalizeEnsName as normalizeViemEnsName } from '../ens.ts';

/**
 * Application-binding principal established by discovery. Authorization is
 * never included; a manifest only supplies metadata.
 */
export type ManifestBinding =
  | { kind: 'none' }
  | { kind: 'origin'; origin: string }
  | { kind: 'ens'; name: string }
  | { kind: 'parent'; parent: string; subpath: readonly string[] };

export type ManifestMechanism =
  | 'explicit-cid'
  | 'explicit-path'
  | 'well-known'
  | 'parent'
  | 'ens-text'
  | 'ens-contenthash';

interface LocationBase {
  mechanism: ManifestMechanism;
  binding: ManifestBinding;
}

export interface ManifestCidLocation extends LocationBase {
  kind: 'cid';
  cid: string;
  /** Optional fixed path beneath the content root (ENSIP-7 discovery). */
  path?: readonly string[];
}

export interface ManifestHttpLocation extends LocationBase {
  kind: 'http';
  url: string;
}

export type ManifestLocation = ManifestCidLocation | ManifestHttpLocation;

/** ENS resolver inputs are injectable; no resolver performs network I/O itself. */
export interface EnsDiscoveryInput {
  /** Resolver-supplying parent name for wildcard/parent-hosted subnames. */
  parent?: string;
  /** Unresolved label sequence below `parent`, unencoded. */
  subpath?: readonly string[];
  /** ENS text record lookup, normally `ercx:manifest`. Null means no record. */
  textRecord?: (name: string, key: 'ercx:manifest') => Promise<string | null | undefined>;
  /** ENSIP-7 contenthash lookup. Null means no contenthash. */
  contenthash?: (name: string) => Promise<string | null | undefined>;
}

export interface ManifestDiscoveryInput {
  /** Connector origin, e.g. `https://app.example`. */
  connectorOrigin?: string;
  /** Already percent-decoded `manifest` value, e.g. from `parseErcXConnectorUri`. */
  manifest?: string;
  /** Session authority name. Only ENS names participate in ENS discovery. */
  authority?: string;
  ens?: EnsDiscoveryInput;
}

const UTF8 = new TextEncoder();
const ENS_SUFFIXES = ['.eth', '.wei', '.gwei'] as const;
const TEXT_RECORD_KEY = 'ercx:manifest' as const;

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

function normalizeEnsName(value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) fail(label);
  let name: string;
  try {
    name = normalizeViemEnsName(value);
  } catch {
    fail(label);
  }
  if (!name.includes('.') || name.startsWith('.') || name.endsWith('.')) fail(label);
  if (UTF8.encode(name).length > 255 || hasControl(name)) fail(label);
  if (/[\s/\\?#@:]/.test(name)) fail(label);
  for (const part of name.split('.')) {
    if (part.length === 0) fail(label);
  }
  return name;
}

function ensAuthority(authority: string | undefined): string | undefined {
  if (!authority) return undefined;
  const name = normalizeEnsName(authority, 'Manifest ENS authority is invalid');
  return ENS_SUFFIXES.some((suffix) => name.endsWith(suffix)) ? name : undefined;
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
  const decoded = normalizeErcXManifest(value);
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

function parentLocation(ens: EnsDiscoveryInput): ManifestHttpLocation | undefined {
  if (ens.parent === undefined) return undefined;
  const parent = normalizeEnsName(ens.parent, 'Manifest parent ENS name is invalid');
  if (ens.subpath === undefined || ens.subpath.length === 0) return undefined;
  const subpath = ens.subpath.map((label) => {
    if (typeof label !== 'string' || label.length === 0 || label === '.' || label === '..') {
      fail('Manifest ENS subpath is invalid');
    }
    if (hasControl(label) || /[/\\?#]/.test(label)) fail('Manifest ENS subpath is invalid');
    return encodeURIComponent(label);
  });
  const url = `https://${parent}/.well-known/eth/${subpath.join('/')}/manifest.json`;
  return {
    kind: 'http',
    url,
    mechanism: 'parent',
    binding: { kind: 'parent', parent, subpath: [...ens.subpath] },
  };
}

function contenthashCid(value: string): string {
  const text = value.trim();
  if (text.startsWith('ipfs://')) {
    const rest = text.slice('ipfs://'.length).replace(/\/+$/, '');
    if (!rest || rest.includes('/')) fail('Manifest ENS contenthash is not an IPFS content root');
    return canonicalCid(rest);
  }
  if (text.startsWith('/ipfs/')) {
    const rest = text.slice('/ipfs/'.length).replace(/\/+$/, '');
    if (!rest || rest.includes('/')) fail('Manifest ENS contenthash is not an IPFS content root');
    return canonicalCid(rest);
  }
  return canonicalCid(text);
}

/**
 * Select exactly one manifest location in specification priority order:
 * explicit parameter, connector well-known, parent-hosted ENS path, ENS text
 * record, then ENSIP-7 contenthash. An unavailable resolver is skipped. Once a
 * location is selected, invalid input or resolver failure never falls through.
 */
export async function discoverManifest(input: ManifestDiscoveryInput): Promise<ManifestLocation> {
  const connectorOrigin = input.connectorOrigin === undefined
    ? undefined
    : normalizeOrigin(input.connectorOrigin);

  if (input.manifest !== undefined) {
    return explicitLocation(input.manifest, connectorOrigin);
  }

  if (connectorOrigin !== undefined) {
    return {
      kind: 'http',
      url: `${connectorOrigin}/.well-known/ercx-manifest`,
      mechanism: 'well-known',
      binding: { kind: 'origin', origin: connectorOrigin },
    };
  }

  const ens = input.ens;
  if (ens !== undefined) {
    const parent = parentLocation(ens);
    if (parent !== undefined) return parent;

    const name = ensAuthority(input.authority);
    if (name !== undefined) {
      if (ens.textRecord !== undefined) {
        const record = await ens.textRecord(name, TEXT_RECORD_KEY);
        if (record !== null && record !== undefined) {
          return {
            kind: 'cid',
            cid: canonicalCid(record.trim()),
            mechanism: 'ens-text',
            binding: { kind: 'ens', name },
          };
        }
      }

      if (ens.contenthash !== undefined) {
        const contenthash = await ens.contenthash(name);
        if (contenthash !== null && contenthash !== undefined && contenthash.trim() !== '') {
          const cid = contenthashCid(contenthash);
          return {
            kind: 'cid',
            cid,
            path: ['.well-known', 'ercx-manifest'],
            mechanism: 'ens-contenthash',
            binding: { kind: 'ens', name },
          };
        }
      }
    }
  }

  fail('Manifest discovery found no applicable location');
}
