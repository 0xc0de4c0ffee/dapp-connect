import { emitDebug, type DebugHandler, type Requester } from 'dapp-connect/shared';
import {
  BLOCK_BYTES, BlockStore, chunkPayload, MAX_BLOCK_BYTES, parseRef, type PayloadRef,
} from './blocks.ts';
import { createCid, parseCid, RAW_CODEC, type Cid } from './cid.ts';
import { IPLD_METHODS } from './methods.ts';
import { resolvePath, type PathOptions, type ResolvedBlock } from './path.ts';

const IPLD_GET = IPLD_METHODS[0];

export interface BlockResponse {
  cid: string;
  size: number;
  data: string;
}

function base64Encode(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64Decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('Block data is invalid');
  }
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameCid(text: string, bytes: Uint8Array, codec: number): boolean {
  const expected = parseCid(text);
  const actual = createCid(bytes, codec);
  const actualParsed = parseCid(actual.text);
  if (expected.codec !== codec || actualParsed.codec !== codec) return false;
  if (expected.digest.length !== actualParsed.digest.length) return false;
  return expected.digest.every((byte, index) => byte === actualParsed.digest[index]);
}

/**
 * Content-addressed block exchange over the connection.
 * `put*` names data locally, `serve` answers `ipld_get`, and `requestBlock`
 * fetches from the peer with multihash verification before storing.
 */
export class BlockExchange {
  constructor(
    readonly store = new BlockStore(),
    readonly requester?: Requester,
    readonly debug?: DebugHandler,
  ) {}

  put(bytes: Uint8Array, codec = RAW_CODEC): Cid {
    const cid = this.store.put(bytes, codec);
    emitDebug(this.debug, 'ipld.exchange', 'block_stored', { bytes: bytes.length, codec }, 'info');
    return cid;
  }

  /**
   * @deprecated Independent chunk CIDs are not a retrievable payload address.
   * Applications that need multi-block content must define their own manifest
   * and reassembly policy; the minimal layer intentionally has no chunk root.
   */
  putPayload(bytes: Uint8Array, chunkSize = BLOCK_BYTES): Cid[] {
    return chunkPayload(bytes, chunkSize).map((chunk) => this.store.put(chunk));
  }

  has(cid: string): boolean {
    return this.store.has(cid);
  }

  serve(cid: string): BlockResponse {
    parseCid(cid);
    const block = this.store.get(cid);
    if (!block) throw new Error('ipld_block_missing');
    emitDebug(this.debug, 'ipld.exchange', 'block_served', { bytes: block.bytes.length }, 'info');
    return { cid, size: block.bytes.length, data: base64Encode(block.bytes) };
  }

  /** Resolve a path across locally held/requested dag-cbor blocks. */
  async resolve(cid: string, path: readonly string[], options?: PathOptions): Promise<ResolvedBlock> {
    return resolvePath(this, cid, path, options);
  }

  /** Serve `{cid, path?}` / `{ref: "ipfs://<cid>/<path>"}` as one block. */
  async serveRef(ref: string | { cid: string; path?: readonly string[] }): Promise<BlockResponse> {
    let cid: string;
    let path: readonly string[];
    if (typeof ref === 'string') {
      const parsed = parseRef(ref.startsWith('ipfs://') ? ref : `ipfs://${ref}`);
      cid = parsed.cid;
      path = parsed.path;
    } else {
      if (!ref || typeof ref !== 'object' || typeof ref.cid !== 'string') {
        throw new Error('Payload reference is invalid');
      }
      cid = ref.cid;
      path = ref.path ?? [];
      if (!Array.isArray(path) || path.length > 64 ||
          path.some((segment) => typeof segment !== 'string' || segment.length > 1_024)) {
        throw new Error('Payload reference path is too large');
      }
    }
    if (path.length === 0) return this.serve(cid);
    const block = await resolvePath(this, cid, path);
    return { cid: block.cid, size: block.bytes.length, data: base64Encode(block.bytes) };
  }

  async requestBlock(cid: string): Promise<Uint8Array> {
    if (!this.requester) throw new Error('Block requester is not configured');
    parseCid(cid);
    const existing = this.store.get(cid);
    if (existing) {
      emitDebug(this.debug, 'ipld.exchange', 'cache_hit', { bytes: existing.bytes.length });
      return existing.bytes;
    }
    emitDebug(this.debug, 'ipld.exchange', 'block_requested');
    const result = await this.requester.request({ method: IPLD_GET, params: { cid } });
    const value: unknown = typeof result === 'string' ? JSON.parse(result) : result;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Block response is invalid');
    }
    const response = value as Record<string, unknown>;
    const { cid: expected, size, data } = response;
    if (expected !== cid || typeof data !== 'string' ||
        !Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > MAX_BLOCK_BYTES) {
      throw new Error('Block response is invalid');
    }
    if (data.length > 4 * Math.ceil(MAX_BLOCK_BYTES / 3)) throw new Error('Block response is invalid');
    let bytes: Uint8Array;
    try {
      bytes = base64Decode(data);
    } catch {
      throw new Error('Block response is invalid');
    }
    if (bytes.length !== size) throw new Error('Block response is invalid');
    const { codec } = parseCid(cid);
    if (!sameCid(cid, bytes, codec)) throw new Error('ipld_block_hash_mismatch');
    this.store.put(bytes, codec);
    emitDebug(this.debug, 'ipld.exchange', 'block_verified', { bytes: bytes.length, codec }, 'info');
    return bytes;
  }

  descriptor(ref: PayloadRef): PayloadRef {
    return { cid: ref.cid, size: ref.size };
  }
}

export interface BlockHandlerTarget {
  handle(
    method: string,
    handler: (params: string[], context: { id: string }) => string | Promise<string>,
  ): void;
}

/** Register the `ipld_get` server on a client or signer endpoint. */
export function serveBlocks(target: BlockHandlerTarget, exchange: BlockExchange): void {
  target.handle(IPLD_GET, async (params) => {
    const raw = params[0];
    if (typeof raw !== 'string' || raw.length > 4_096) throw new Error('ipld_request_invalid');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('ipld_request_invalid');
    }
    if (typeof parsed === 'string') {
      return JSON.stringify(await exchange.serveRef(parsed));
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ipld_request_invalid');
    }
    const request = parsed as Record<string, unknown>;
    if (typeof request.ref === 'string') {
      return JSON.stringify(await exchange.serveRef(request.ref));
    }
    if (typeof request.cid !== 'string') throw new Error('ipld_request_invalid');
    if (request.path !== undefined && (!Array.isArray(request.path) ||
        request.path.some((segment) => typeof segment !== 'string'))) {
      throw new Error('ipld_request_invalid');
    }
    const path = request.path as string[] | undefined;
    return JSON.stringify(await exchange.serveRef({ cid: request.cid, ...(path ? { path } : {}) }));
  });
}
