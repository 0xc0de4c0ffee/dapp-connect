/** Curated display identity. EVM manifest context is attached by `withManifest`. */
export interface DappInfo {
  id: string;
  name: string;
  url: string;
  icon?: string;
  description?: string;
  /** CAIP-2 EVM chains this dapp supports, e.g. `eip155:1`. */
  chains?: string[];
}

export interface DappCatalog {
  version: 1;
  dapps: DappInfo[];
}

/** Display metadata; structurally compatible with core client metadata. */
export interface DappMetadata {
  name: string;
  url: string;
  image?: string;
}

const MAX_CATALOG_BYTES = 1_048_576;
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const NAME = /^[^\u0000-\u001f]{1,128}$/;
const CHAIN = /^eip155:(0|[1-9][0-9]*)$/;

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error(`${label} is invalid`);
  return value;
}

function url(value: unknown, label: string): string {
  const raw = text(value, label, 2_048);
  const parsed = new URL(raw);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(`${label} must be an http(s) URL`);
  }
  return parsed.toString();
}

export function parseDapp(value: unknown): DappInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Dapp info is invalid');
  const record = value as Record<string, unknown>;
  const id = text(record.id, 'Dapp id', 64).toLowerCase();
  if (!ID.test(id)) throw new Error('Dapp id is invalid');
  const name = text(record.name, 'Dapp name', 128);
  if (!NAME.test(name)) throw new Error('Dapp name is invalid');
  const info: DappInfo = { id, name, url: url(record.url, 'Dapp url') };
  if (record.icon !== undefined) info.icon = url(record.icon, 'Dapp icon');
  if (record.description !== undefined) {
    info.description = text(record.description, 'Dapp description', 512);
  }
  if (record.chains !== undefined) {
    if (!Array.isArray(record.chains) || record.chains.length > 16) {
      throw new Error('Dapp chains are invalid');
    }
    info.chains = [...new Set(record.chains.map((chain) => {
      if (typeof chain !== 'string' || !CHAIN.test(chain)) throw new Error('Dapp chain is invalid');
      return chain;
    }))];
  }
  return info;
}

export function parseCatalog(value: unknown): DappCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Dapp catalog is invalid');
  const record = value as Record<string, unknown>;
  if (record.version !== 1) throw new Error('Dapp catalog version is unsupported');
  if (!Array.isArray(record.dapps) || record.dapps.length === 0 || record.dapps.length > 256) {
    throw new Error('Dapp catalog entries are invalid');
  }
  const dapps = record.dapps.map(parseDapp);
  if (new Set(dapps.map((dapp) => dapp.id)).size !== dapps.length) {
    throw new Error('Dapp catalog ids are duplicated');
  }
  return { version: 1, dapps };
}

/** Load a curated catalog maintained outside the application bundle. */
export async function loadCatalog(
  source: string | URL,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<DappCatalog> {
  const response = await fetcher(source, { redirect: 'error' });
  if (!response.ok) throw new Error(`Dapp catalog request failed: ${response.status}`);
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > MAX_CATALOG_BYTES) {
    throw new Error('Dapp catalog is too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Dapp catalog is not valid JSON');
  }
  return parseCatalog(parsed);
}

export interface DappRegistry {
  get(id: string): DappInfo | undefined;
  /** Match a catalog entry by id first, then by exact URL origin. */
  resolve(input: { id?: string; origin?: string }): DappInfo | undefined;
  metadata(id: string): DappMetadata | undefined;
}

export function registry(catalog: DappCatalog): DappRegistry {
  const byId = new Map(catalog.dapps.map((dapp) => [dapp.id, dapp]));
  let byOrigin: Map<string, DappInfo> | undefined;
  return {
    get: (id) => byId.get(id.toLowerCase()),
    resolve(input) {
      if (input.id) {
        const match = byId.get(input.id.toLowerCase());
        if (match) return match;
      }
      if (input.origin) {
        if (!byOrigin) {
          byOrigin = new Map();
          for (const dapp of catalog.dapps) {
            const origin = new URL(dapp.url).origin;
            if (!byOrigin.has(origin)) byOrigin.set(origin, dapp);
          }
        }
        return byOrigin.get(input.origin);
      }
      return undefined;
    },
    metadata(id) {
      const dapp = byId.get(id.toLowerCase());
      return dapp ? dappMetadata(dapp) : undefined;
    },
  };
}

export function dappMetadata(dapp: DappInfo): DappMetadata {
  return {
    name: dapp.name,
    url: dapp.url,
    ...(dapp.icon !== undefined ? { image: dapp.icon } : {}),
  };
}
