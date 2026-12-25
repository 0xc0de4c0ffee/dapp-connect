import { bytesToHex } from '@noble/hashes/utils.js';
import * as cborg from 'cborg';
import { cidBase32, cidFromDigest, DAG_PB_CODEC } from '../ipld/cid.ts';

/**
 * Minimal reader for the CBOR metadata suffix Solidity appends to runtime
 * bytecode (`code ‖ CBOR map ‖ uint16be(CBOR length)`). A trailer reference
 * describes compiler metadata, not a verified manifest or an ENS resolver.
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
const METADATA_OPTIONS: cborg.DecodeOptions = {
  allowIndefinite: false,
  allowNaN: false,
  allowInfinity: false,
  allowBigInt: false,
  strict: false,
  useMaps: true,
  rejectDuplicateMapKeys: true,
  rejectInvalidUtf8: true,
  coerceUndefinedToNull: false,
};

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
    parsed = cborg.decode(runtimeCode.subarray(start, start + length), METADATA_OPTIONS);
  } catch {
    return undefined;
  }
  if (!(parsed instanceof Map)) return undefined;
  for (const key of parsed.keys()) {
    if (typeof key !== 'string') return undefined;
  }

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
