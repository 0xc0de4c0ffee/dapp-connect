import { utf8ToBytes } from '@noble/hashes/utils.js';
import { toFunctionSelector } from 'viem';
import { createCid, parseCid } from '../ipld/cid.ts';
import { parseReturnTypes, parseSignature } from './abi-types.ts';
import { assertEvmChainId } from 'dapp-connect/shared';

export type EvmFunctionKind = 'read' | 'write' | 'admin';

export interface EvmFunctionAbi {
  /** Canonical signature, e.g. `transfer(address,uint256)`. */
  signature: string;
  kind: EvmFunctionKind;
  /** Optional 4-byte selector; must match the signature when present. */
  selector?: string;
  /** Role name for write/admin functions. */
  role?: string;
  /** Optional human readable return type. */
  returns?: string;
}

export interface EvmContractAccess {
  address: string;
  name?: string;
  /** e.g. `erc20`, `erc721`, `erc4626`. */
  standard?: string;
  abiCid?: string;
  descriptorCid?: string;
  functions: EvmFunctionAbi[];
  roles?: string[];
  proxy?: { kind: 'erc2535' | 'erc1967'; implementation?: string; facetsCid?: string };
}

export interface EvmAccessManifest {
  v: 1;
  chainId: string;
  contracts: EvmContractAccess[];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE = /^[A-Za-z_][A-Za-z0-9_]*\([A-Za-z0-9_[\],()]*\)$/;
const SELECTOR = /^0x[0-9a-fA-F]{8}$/;
const ROLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const STANDARD = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_CONTRACTS = 64;
const MAX_FUNCTIONS = 256;
const MAX_TOTAL_FUNCTIONS = 1_024;
const MAX_TEXT = 128;

export function selectorOf(signature: string): string {
  if (!SIGNATURE.test(signature)) throw new Error('EVM function signature is invalid');
  const { name, types } = parseSignature(signature);
  return toFunctionSelector(`${name}(${types.join(',')})`);
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_TEXT) throw new Error(`${label} is invalid`);
  return value;
}

function optionalCid(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error('EVM manifest CID is invalid');
  try {
    parseCid(value);
  } catch {
    throw new Error('EVM manifest CID is invalid');
  }
  return value;
}

function parseFunction(value: unknown): EvmFunctionAbi {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('EVM function is invalid');
  const { signature, kind, selector, role, returns } = value as Record<string, unknown>;
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) {
    throw new Error('EVM function signature is invalid');
  }
  try {
    parseSignature(signature);
  } catch {
    throw new Error('EVM function signature is invalid');
  }
  if (kind !== 'read' && kind !== 'write' && kind !== 'admin') throw new Error('EVM function kind is invalid');
  const derived = selectorOf(signature);
  if (selector !== undefined &&
      (typeof selector !== 'string' || !SELECTOR.test(selector) ||
       selector.toLowerCase() !== derived)) {
    throw new Error('EVM function selector does not match its signature');
  }
  if (role !== undefined && (kind === 'read' || typeof role !== 'string' || !ROLE.test(role))) {
    throw new Error('EVM function role is invalid');
  }
  let returnType: string | undefined;
  if (returns !== undefined) {
    returnType = text(returns, 'EVM function return');
    try {
      parseReturnTypes(returnType);
    } catch {
      throw new Error('EVM function return is invalid');
    }
  }
  return {
    signature,
    kind,
    selector: derived,
    ...(role !== undefined ? { role: role as string } : {}),
    ...(returnType !== undefined ? { returns: returnType } : {}),
  };
}

function parseContractRoles(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64 ||
      value.some((role) => typeof role !== 'string' || !ROLE.test(role))) {
    throw new Error('EVM contract roles are invalid');
  }
  return [...new Set(value as string[])];
}

function parseContractProxy(value: unknown): EvmContractAccess['proxy'] | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EVM contract proxy is invalid');
  }
  const { kind, implementation, facetsCid } = value as Record<string, unknown>;
  if (kind !== 'erc2535' && kind !== 'erc1967') throw new Error('EVM contract proxy is invalid');
  if (implementation !== undefined &&
      (typeof implementation !== 'string' || !ADDRESS.test(implementation))) {
    throw new Error('EVM contract proxy implementation is invalid');
  }
  const parsedFacetsCid = optionalCid(facetsCid);
  return {
    kind,
    ...(implementation !== undefined ? { implementation: implementation.toLowerCase() } : {}),
    ...(parsedFacetsCid !== undefined ? { facetsCid: parsedFacetsCid } : {}),
  };
}

function parseContract(value: unknown): EvmContractAccess {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('EVM contract is invalid');
  const contract = value as Record<string, unknown>;
  if (typeof contract.address !== 'string' || !ADDRESS.test(contract.address)) {
    throw new Error('EVM contract address is invalid');
  }
  if (!Array.isArray(contract.functions) || contract.functions.length === 0 ||
      contract.functions.length > MAX_FUNCTIONS) {
    throw new Error('EVM contract functions are invalid');
  }
  const functions = contract.functions.map(parseFunction);
  const selectors = new Set(functions.map((fn) => fn.selector!));
  if (selectors.size !== functions.length) throw new Error('EVM contract functions are duplicated');
  if (contract.name !== undefined) text(contract.name, 'EVM contract name');
  if (contract.standard !== undefined &&
      (typeof contract.standard !== 'string' || !STANDARD.test(contract.standard))) {
    throw new Error('EVM contract standard is invalid');
  }
  const roles = parseContractRoles(contract.roles);
  const proxy = parseContractProxy(contract.proxy);
  const abiCid = optionalCid(contract.abiCid);
  const descriptorCid = optionalCid(contract.descriptorCid);
  return {
    address: contract.address.toLowerCase(),
    ...(contract.name !== undefined ? { name: contract.name as string } : {}),
    ...(contract.standard !== undefined ? { standard: contract.standard as string } : {}),
    ...(abiCid !== undefined ? { abiCid } : {}),
    ...(descriptorCid !== undefined ? { descriptorCid } : {}),
    functions,
    ...(roles !== undefined ? { roles } : {}),
    ...(proxy !== undefined ? { proxy } : {}),
  };
}

/** Validates and normalizes an access manifest (bounded, selector-checked). */
export function parseAccessManifest(value: unknown): EvmAccessManifest {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EVM manifest is invalid');
  }
  const manifest = parsed as Record<string, unknown>;
  if (manifest.v !== 1) throw new Error('EVM manifest version is unsupported');
  const chainId = assertEvmChainId(manifest.chainId);
  if (!Array.isArray(manifest.contracts) || manifest.contracts.length === 0 ||
      manifest.contracts.length > MAX_CONTRACTS) {
    throw new Error('EVM manifest contracts are invalid');
  }
  const contracts = manifest.contracts.map(parseContract);
  if (contracts.reduce((total, item) => total + item.functions.length, 0) > MAX_TOTAL_FUNCTIONS) {
    throw new Error('EVM manifest is too large');
  }
  const addresses = new Set(contracts.map((item) => item.address.toLowerCase()));
  if (addresses.size !== contracts.length) throw new Error('EVM manifest contracts are duplicated');
  return { v: 1, chainId, contracts };
}

export function encodeAccessManifest(manifest: EvmAccessManifest): string {
  return JSON.stringify(parseAccessManifest(manifest));
}

/** Deterministic raw-block CID of the canonical manifest JSON. */
export function manifestCid(manifest: EvmAccessManifest): string {
  return createCid(utf8ToBytes(encodeAccessManifest(manifest))).text;
}

export function manifestBytes(manifest: EvmAccessManifest): Uint8Array {
  return utf8ToBytes(encodeAccessManifest(manifest));
}

export type WithManifest<T extends object> = T & { manifest?: EvmAccessManifest };

/** Attach and validate EVM context without coupling the catalog to EVM. */
export function withManifest<T extends object>(
  dapp: T,
  manifest: EvmAccessManifest | undefined,
): WithManifest<T> {
  if (!manifest) return dapp;
  return { ...dapp, manifest: parseAccessManifest(manifest) };
}
