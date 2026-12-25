/** Viem-backed ABI value encoding/decoding with strict canonical validation. */

import {
  decodeAbiParameters,
  encodeAbiParameters,
  keccak256,
  parseAbiParameters,
  toFunctionSelector,
} from 'viem';
import {
  MAX_ABI_BYTES,
  MAX_ARRAY_LENGTH,
  MAX_STRING,
  parseReturnTypes,
  parseSignature,
  parseType,
  type AbiType,
} from './abi-types.ts';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;
const PARAMETER_CACHE = new Map<string, readonly import('viem').AbiParameter[]>();

function viemParameters(types: readonly string[]): readonly import('viem').AbiParameter[] {
  if (types.length === 0) return [];
  const key = types.join(',');
  let cached = PARAMETER_CACHE.get(key);
  if (!cached) {
    const parsed = parseAbiParameters(key);
    cached = Array.isArray(parsed) ? parsed : [parsed];
    PARAMETER_CACHE.set(key, cached);
  }
  return cached;
}

function integerValue(value: unknown, type: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) return BigInt(value);
  throw new Error(`ABI ${type} value must be an integer`);
}

function normalizeValue(type: AbiType, value: unknown): unknown {
  switch (type.kind) {
    case 'uint':
    case 'int': {
      const number = integerValue(value, `${type.kind}${type.bits}`);
      if (type.kind === 'uint') {
        if (number < 0n || number >= 1n << BigInt(type.bits)) throw new Error('ABI uint value is out of range');
      } else {
        const limit = 1n << BigInt(type.bits - 1);
        if (number < -limit || number >= limit) throw new Error('ABI int value is out of range');
      }
      return number;
    }
    case 'address':
      if (typeof value !== 'string' || !ADDRESS.test(value)) throw new Error('ABI address value is invalid');
      return value;
    case 'bool':
      if (typeof value !== 'boolean') throw new Error('ABI bool value is invalid');
      return value;
    case 'fixedBytes':
      if (typeof value !== 'string' || !HEX_BYTES.test(value) || value.length !== 2 + type.size * 2) {
        throw new Error(`ABI bytes${type.size} value is invalid`);
      }
      return value;
    case 'bytes':
      if (typeof value !== 'string' || !HEX_BYTES.test(value)) throw new Error('ABI bytes value is invalid');
      return value;
    case 'string':
      if (typeof value !== 'string') throw new Error('ABI string value is invalid');
      if (value.length > MAX_STRING) throw new Error('ABI string value is too long');
      return value;
    case 'array': {
      if (!Array.isArray(value)) throw new Error('ABI array value is invalid');
      if (value.length > MAX_ARRAY_LENGTH) throw new Error('ABI array value is too large');
      if (type.length !== null && value.length !== type.length) {
        throw new Error('ABI fixed array length does not match type');
      }
      return value.map((item) => normalizeValue(type.element, item));
    }
  }
}

function normalizeDecoded(type: AbiType, value: unknown): unknown {
  if (type.kind === 'address') return (value as string).toLowerCase();
  if (type.kind === 'uint' || type.kind === 'int') return BigInt(value as bigint | number);
  if (type.kind === 'array') {
    return (value as unknown[]).map((item) => normalizeDecoded(type.element, item));
  }
  return value;
}

function decodeErrorMessage(error: unknown): string {
  const message = error instanceof Error
    ? ((error as Error & { shortMessage?: string }).shortMessage ?? error.message)
    : String(error);
  if (/bool/i.test(message)) return 'ABI bool is not canonical';
  if (/position|offset|out of bounds/i.test(message)) return 'ABI dynamic offset is invalid';
  return `ABI data is invalid: ${message}`;
}

export function decodeArgs(types: readonly string[], data: string): unknown[] {
  if (typeof data !== 'string' || !HEX_BYTES.test(data) || data.length > 2 + MAX_ABI_BYTES * 2) {
    throw new Error('ABI data must be even-length hex of at most 2 MiB');
  }
  const parsed = types.map(parseType);
  const parameters = viemParameters(types);
  let decoded: readonly unknown[];
  try {
    decoded = decodeAbiParameters(parameters, data as `0x${string}`);
  } catch (error) {
    throw new Error(decodeErrorMessage(error));
  }
  let canonical: string;
  try {
    canonical = encodeAbiParameters(parameters, decoded);
  } catch {
    throw new Error('ABI data is not canonical');
  }
  if (canonical.toLowerCase() !== data.toLowerCase()) {
    if (canonical.length < data.length) {
      throw new Error('ABI data has unreferenced trailing bytes');
    }
    throw new Error('ABI padding or encoding is not canonical');
  }
  return decoded.map((value, index) => normalizeDecoded(parsed[index]!, value));
}

export function encodeArgs(types: readonly string[], args: readonly unknown[]): string {
  const parsed = types.map(parseType);
  if (parsed.length !== args.length) throw new Error('ABI argument count does not match signature');
  const values = parsed.map((type, index) => normalizeValue(type, args[index]));
  let encoded: string;
  try {
    encoded = encodeAbiParameters(viemParameters(types), values);
  } catch (error) {
    throw new Error(decodeErrorMessage(error));
  }
  encoded = encoded.toLowerCase();
  if (encoded.length > 2 + MAX_ABI_BYTES * 2) throw new Error('ABI data is too large');
  return encoded;
}

export function decodeFunctionResult(returns: string, data: string): unknown[] {
  return decodeArgs(parseReturnTypes(returns), data);
}

export function encodeFunctionCall(signature: string, args: readonly unknown[]): string {
  const { name, types } = parseSignature(signature);
  const selector = toFunctionSelector(`${name}(${types.join(',')})`);
  return `${selector}${encodeArgs(types, args).slice(2)}`;
}

export function argsHash(signature: string, args: readonly unknown[]): string {
  const { types } = parseSignature(signature);
  const encoded = encodeArgs(types, args) as `0x${string}`;
  return keccak256(encoded);
}
