/** Bounded manifest wire model types and limits. */

import type { Link } from './value.ts';

export type Cid = string;
export type Hex64 = string;
export type Hex128 = string;
export type Address = `0x${string}`;
export type MethodName = string;

export interface BlockInfo {
  size: number;
  mediaType: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

export interface Signature {
  /** CAIP-10: `eip155:<chainId>:<address>` or `nostr:1237:<hex64>`. */
  signer: string;
  /** 65-byte `0x` rsv for eip155; 128 lowercase hex for nostr. */
  signature: string;
}

export interface Contract {
  chainId: number;
  address: Address;
  name?: string;
  /** Publisher-declared ERC numbers; not on-chain compliance proofs. */
  standards?: number[];
  abi: Link;
  clearSigning?: Link;
  [key: string]: unknown;
}

export interface ManifestRoot {
  version: 1;
  /** Opaque publisher claim, never an origin or permission. */
  id?: string;
  name: string;
  description?: string;
  methods?: MethodName[];
  icon?: Link;
  /** Opaque identifiers; never parsed or resolved by this module. */
  maintainers?: string[];
  contracts?: Contract[];
  agents?: Link;
  blocks?: Record<Cid, BlockInfo>;
  previous?: Link;
  updatedAt: number;
  [key: string]: unknown;
}

export interface ManifestEnvelope {
  version: 1;
  root: Link;
  signatures?: Signature[];
  [key: string]: unknown;
}


export const MANIFEST_VERSION = 1;

export const MANIFEST_LIMITS = {
  envelopeBytes: 64 * 1024,
  rootBytes: 256 * 1024,
  abiBytes: 1024 * 1024,
  otherBlockBytes: 1024 * 1024,
  descriptorBytes: 256 * 1024,
  iconBytes: 256 * 1024,
  agentsBytes: 1024 * 1024,
  totalFetchedBytes: 8 * 1024 * 1024,
  rootLinks: 128,
  contracts: 64,
  standardsPerContract: 16,
  methods: 64,
  maintainers: 16,
  signatures: 16,
  signatureBytes: 4 * 1024,
  nameBytes: 128,
  idBytes: 255,
  maintainerBytes: 255,
  methodBytes: 128,
  cidBytes: 128,
  urlBytes: 2 * 1024,
  descriptionBytes: 4 * 1024,
  blockDescriptionBytes: 512,
} as const;
