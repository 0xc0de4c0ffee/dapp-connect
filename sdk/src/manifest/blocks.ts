import { canonicalCid } from './value.ts';
import { MANIFEST_LIMITS, type ManifestRoot } from './model.ts';
import { assertManifestLeafCodec } from './parse.ts';
import { verifyCidBytes, type ManifestBlock, type ManifestCidResolver } from './fetch.ts';

export interface ManifestBlockOptions {
  cidResolver: ManifestCidResolver;
  timeoutMs?: number;
  maxTotalBytes?: number;
}

export interface LoadedManifestBlock {
  cid: string;
  bytes: Uint8Array;
  mediaType: string;
  description?: string;
}

const ROLE_LIMITS: Array<{ prefix: string; limit: number }> = [
  { prefix: 'image/', limit: MANIFEST_LIMITS.iconBytes },
  { prefix: 'text/', limit: MANIFEST_LIMITS.agentsBytes },
  { prefix: 'application/json', limit: MANIFEST_LIMITS.abiBytes },
  { prefix: 'application/vnd.ipld.dag-cbor', limit: MANIFEST_LIMITS.abiBytes },
];

function blockLimit(mediaType: string): number {
  const lower = mediaType.toLowerCase();
  for (const role of ROLE_LIMITS) {
    if (lower.startsWith(role.prefix)) return role.limit;
  }
  return MANIFEST_LIMITS.otherBlockBytes;
}

/** Role limits from the root links; a shared CID keeps the strictest limit. */
function declaredLimits(root: ManifestRoot, cid: string): number[] {
  const limits: number[] = [];
  if (root.icon?.['/'] === cid) limits.push(MANIFEST_LIMITS.iconBytes);
  if (root.agents?.['/'] === cid) limits.push(MANIFEST_LIMITS.agentsBytes);
  for (const contract of root.contracts ?? []) {
    if (contract.abi['/'] === cid) limits.push(MANIFEST_LIMITS.abiBytes);
    if (contract.clearSigning?.['/'] === cid) limits.push(MANIFEST_LIMITS.descriptorBytes);
  }
  return limits;
}

function blockBytes(block: Uint8Array | ManifestBlock): { bytes: Uint8Array; mediaType?: string } {
  if (block instanceof Uint8Array) return { bytes: block };
  if (!block || !(block.bytes instanceof Uint8Array)) throw new Error('Manifest block is invalid');
  return {
    bytes: block.bytes,
    ...(block.mediaType === undefined ? {} : { mediaType: block.mediaType }),
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Manifest block retrieval timed out')), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** Bounded, cached loader for root-linked content blocks. */
export class ManifestBlockLoader {
  readonly #cache = new Map<string, LoadedManifestBlock>();
  readonly #inflight = new Map<string, Promise<LoadedManifestBlock>>();
  readonly #root: ManifestRoot;
  readonly #options: ManifestBlockOptions;
  #total = 0;

  constructor(root: ManifestRoot, options: ManifestBlockOptions) {
    if (!options.cidResolver) throw new Error('Manifest CID resolver is not configured');
    if (options.timeoutMs !== undefined &&
        (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new Error('Manifest block timeout is invalid');
    }
    if (options.maxTotalBytes !== undefined &&
        (!Number.isSafeInteger(options.maxTotalBytes) || options.maxTotalBytes <= 0)) {
      throw new Error('Manifest block total limit is invalid');
    }
    this.#root = root;
    this.#options = options;
  }

  get totalBytes(): number {
    return this.#total;
  }

  /** Concurrent loads of one CID share a single fetch and budget charge. */
  async load(cidValue: string): Promise<LoadedManifestBlock> {
    const cid = canonicalCid(cidValue);
    const cached = this.#cache.get(cid);
    if (cached) return cached;
    const inflight = this.#inflight.get(cid);
    if (inflight) return inflight;
    const pending = this.#loadBlock(cid);
    this.#inflight.set(cid, pending);
    try {
      return await pending;
    } finally {
      this.#inflight.delete(cid);
    }
  }

  async #loadBlock(cid: string): Promise<LoadedManifestBlock> {
    const info = this.#root.blocks?.[cid];
    if (!info) throw new Error('Manifest block is not declared in the root');
    assertManifestLeafCodec(cid, info.mediaType);
    const limit = Math.min(
      blockLimit(info.mediaType),
      ...declaredLimits(this.#root, cid),
      MANIFEST_LIMITS.otherBlockBytes,
    );
    // Callers may tighten the aggregate budget but never raise the draft ceiling.
    const maxTotal = Math.min(
      this.#options.maxTotalBytes ?? MANIFEST_LIMITS.totalFetchedBytes,
      MANIFEST_LIMITS.totalFetchedBytes,
    );
    const block = blockBytes(await withTimeout(
      Promise.resolve(this.#options.cidResolver(cid)),
      this.#options.timeoutMs ?? 10_000,
    ));
    if (this.#total + block.bytes.length > maxTotal) {
      throw new Error('Manifest total fetched bytes exceed the limit');
    }
    // Charge retrieved bytes even when validation fails: retries and invalid
    // responses must not bypass the aggregate fetch ceiling.
    this.#total += block.bytes.length;
    if (block.bytes.length > limit) throw new Error('Manifest block is too large');
    if (block.mediaType !== undefined &&
        block.mediaType.toLowerCase() !== info.mediaType.toLowerCase()) {
      throw new Error('Manifest block media type does not match the root');
    }
    verifyCidBytes(cid, block.bytes);
    if (block.bytes.length !== info.size) {
      throw new Error('Manifest block size does not match the root');
    }
    const loaded: LoadedManifestBlock = {
      cid,
      bytes: block.bytes,
      mediaType: info.mediaType,
      ...(info.description === undefined ? {} : { description: info.description }),
    };
    this.#cache.set(cid, loaded);
    return loaded;
  }
}
