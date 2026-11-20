import { bytesToHex } from '@noble/hashes/utils.js';
import { cidBase32, cidFromDigest, DAG_PB_CODEC } from '../ipld/cid.ts';

/**
 * Minimal reader for the CBOR metadata suffix Solidity appends to runtime
 * bytecode (`code ‖ CBOR map ‖ uint16be(CBOR length)`). This is the same data
 * `getcode.eth` exposes via ENS contenthash.
 */

export interface ContractMetadata {
  /** Metadata JSON CID (base32, dag-pb), when the `ipfs` key is present. */
  cid?: string;
  /** Swarm hash (hex), when `bzzr1`/`bzzr0` is present. */
  swarm?: string;
  /** Compiler version from the `solc` key, when present. */
  solc?: string;
  experimental?: boolean;
}

const MAX_METADATA_BYTES = 8_192;
const decoder = new TextDecoder();

function readUint(bytes: Uint8Array, offset: number, info: number): { value: number; offset: number } {
  if (info < 24) return { value: info, offset };
  const widths = [1, 2, 4, 8];
  const width = widths[info - 24];
  if (width === undefined || offset + width > bytes.length) throw new Error('CBOR is invalid');
  let value = 0;
  for (let index = 0; index < width; index++) value = value * 256 + bytes[offset + index]!;
  if (!Number.isSafeInteger(value)) throw new Error('CBOR is invalid');
  return { value, offset: offset + width };
}

function decodeValue(bytes: Uint8Array, offset: number): { value: unknown; offset: number } {
  if (offset >= bytes.length) throw new Error('CBOR is invalid');
  const head = bytes[offset++]!;
  const major = head >> 5;
  const info = head & 0x1f;
  if (major === 7) {
    if (info === 20) return { value: false, offset };
    if (info === 21) return { value: true, offset };
    if (info === 22) return { value: null, offset };
    throw new Error('CBOR is unsupported');
  }
  if (major === 6) throw new Error('CBOR is unsupported');
  const length = readUint(bytes, offset, info);
  offset = length.offset;
  if (major === 0) return { value: length.value, offset };
  if (major === 1) return { value: -1 - length.value, offset };
  if (major === 2) {
    if (offset + length.value > bytes.length) throw new Error('CBOR is invalid');
    return { value: bytes.subarray(offset, offset + length.value), offset: offset + length.value };
  }
  if (major === 3) {
    if (offset + length.value > bytes.length) throw new Error('CBOR is invalid');
    return { value: decoder.decode(bytes.subarray(offset, offset + length.value)), offset: offset + length.value };
  }
  if (major === 4) {
    const items: unknown[] = [];
    for (let index = 0; index < length.value; index++) {
      const item = decodeValue(bytes, offset);
      items.push(item.value);
      offset = item.offset;
    }
    return { value: items, offset };
  }
  if (major === 5) {
    const map = new Map<string, unknown>();
    for (let index = 0; index < length.value; index++) {
      const key = decodeValue(bytes, offset);
      const value = decodeValue(bytes, key.offset);
      if (typeof key.value !== 'string') throw new Error('CBOR map key is invalid');
      map.set(key.value, value.value);
      offset = value.offset;
    }
    return { value: map, offset };
  }
  throw new Error('CBOR is unsupported');
}

function solcVersion(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array && value.length === 3) {
    return `${value[0]}.${value[1]}.${value[2]}`;
  }
  return undefined;
}

/** Parse the metadata suffix; returns undefined when there is none. */
export function readContractMetadata(runtimeCode: Uint8Array): ContractMetadata | undefined {
  if (runtimeCode.length < 4) return undefined;
  const length = (runtimeCode[runtimeCode.length - 2]! << 8) | runtimeCode[runtimeCode.length - 1]!;
  if (length < 1 || length > MAX_METADATA_BYTES || length + 2 > runtimeCode.length) return undefined;
  const start = runtimeCode.length - 2 - length;
  let parsed: unknown;
  try {
    parsed = decodeValue(runtimeCode.subarray(start, start + length), 0).value;
  } catch {
    return undefined;
  }
  if (!(parsed instanceof Map)) return undefined;

  const ipfs = parsed.get('ipfs');
  let cid: string | undefined;
  if (ipfs instanceof Uint8Array && ipfs.length === 34 && ipfs[0] === 0x12 && ipfs[1] === 0x20) {
    cid = cidBase32(cidFromDigest(ipfs.subarray(2), DAG_PB_CODEC));
  }
  const swarmBytes = parsed.get('bzzr1') ?? parsed.get('bzzr0');
  const swarm = swarmBytes instanceof Uint8Array ? swarmBytes : undefined;
  const solc = solcVersion(parsed.get('solc'));
  const experimental = parsed.get('experimental');
  if (cid === undefined && swarm === undefined && solc === undefined) return undefined;
  return {
    ...(cid !== undefined ? { cid } : {}),
    ...(swarm !== undefined ? { swarm: bytesToHex(swarm) } : {}),
    ...(solc !== undefined ? { solc } : {}),
    ...(typeof experimental === 'boolean' ? { experimental } : {}),
  };
}
