import { createCid, parseCid } from '../ipld/cid.ts';
import type { BlockExchange } from '../ipld/exchange.ts';
import { manifestCid, parseAccessManifest, type EvmAccessManifest } from './manifest.ts';

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_DESCRIPTOR_BYTES = 256 * 1024;
const MAX_ABI_BYTES = 1024 * 1024;
const MAX_ABI_ITEMS = 4096;
const ABI_TYPES = new Set(['function', 'event', 'error', 'constructor', 'fallback', 'receive']);

type Exchange = Pick<BlockExchange, 'requestBlock'>;

async function fetchJson(exchange: Exchange, cid: string, maxBytes: number): Promise<unknown> {
  const bytes = await exchange.requestBlock(cid);
  if (bytes.length > maxBytes) throw new Error('EVM JSON block is too large');
  const expected = parseCid(cid);
  const actual = parseCid(createCid(bytes, expected.codec).text);
  if (expected.digest.length !== actual.digest.length ||
      expected.digest.some((byte, index) => byte !== actual.digest[index])) {
    throw new Error('EVM JSON block hash mismatch');
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return JSON.parse(text) as unknown;
}

export async function fetchManifest(exchange: Exchange, cid: string): Promise<EvmAccessManifest> {
  const manifest = parseAccessManifest(await fetchJson(exchange, cid, MAX_MANIFEST_BYTES));
  const expected = parseCid(cid);
  const canonical = parseCid(manifestCid(manifest));
  if (expected.codec !== canonical.codec || expected.digest.length !== canonical.digest.length ||
      expected.digest.some((byte, index) => byte !== canonical.digest[index])) {
    throw new Error('EVM manifest is not canonical');
  }
  return manifest;
}

export async function fetchAbi(exchange: Exchange, cid: string): Promise<unknown[]> {
  const value = await fetchJson(exchange, cid, MAX_ABI_BYTES);
  if (!Array.isArray(value) || value.length > MAX_ABI_ITEMS || value.some((item) =>
    !item || typeof item !== 'object' || Array.isArray(item) ||
    typeof (item as Record<string, unknown>).type !== 'string' ||
    !ABI_TYPES.has((item as Record<string, unknown>).type as string))) {
    throw new Error('EVM ABI is invalid');
  }
  return value;
}

export async function fetchDescriptor(exchange: Exchange, cid: string): Promise<Record<string, unknown>> {
  const value = await fetchJson(exchange, cid, MAX_DESCRIPTOR_BYTES);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EVM descriptor is invalid');
  }
  return value as Record<string, unknown>;
}
