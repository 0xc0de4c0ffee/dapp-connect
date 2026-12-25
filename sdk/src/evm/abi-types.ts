/** ABI signature/type parsing and declaration validation. */

export interface AbiSignature {
  name: string;
  types: string[];
}

export type AbiType =
  | { kind: 'uint'; bits: number }
  | { kind: 'int'; bits: number }
  | { kind: 'address' }
  | { kind: 'bool' }
  | { kind: 'fixedBytes'; size: number }
  | { kind: 'bytes' }
  | { kind: 'string' }
  | { kind: 'array'; length: number | null; element: AbiType };

export const ABI_SIGNATURE = /^([A-Za-z_$][A-Za-z0-9_$]*)\((.*)\)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;
const ARRAY_SUFFIX = /^(.*)\[(\d*)\]$/;
export const MAX_STRING = 65_536;
export const MAX_ARRAY_LENGTH = 65_536;
export const MAX_ABI_BYTES = 2 * 1_048_576;

const MAX_TYPE_DEPTH = 64;

export function parseType(type: string, depth = 0): AbiType {
  if (depth > MAX_TYPE_DEPTH) throw new Error(`ABI type is invalid: ${type}`);
  const value = type.trim();
  const array = ARRAY_SUFFIX.exec(value);
  if (array) {
    const inner = array[1];
    const length = array[2];
    if (inner === undefined || length === undefined || inner.trim() === '') {
      throw new Error(`ABI type is invalid: ${type}`);
    }
    return {
      kind: 'array',
      length: length === '' ? null : parseArrayLength(length, type),
      element: parseType(inner, depth + 1),
    };
  }
  if (value === 'address') return { kind: 'address' };
  if (value === 'bool') return { kind: 'bool' };
  if (value === 'bytes') return { kind: 'bytes' };
  if (value === 'string') return { kind: 'string' };
  const integer = /^(u?)int([0-9]+)$/.exec(value);
  if (integer) {
    const bits = parseLength(integer[2] as string, type);
    if (bits < 8 || bits > 256 || bits % 8 !== 0) {
      throw new Error(`ABI integer type is invalid: ${type}`);
    }
    return { kind: integer[1] === 'u' ? 'uint' : 'int', bits };
  }
  const fixedBytes = /^bytes([0-9]+)$/.exec(value);
  if (fixedBytes) {
    const size = parseLength(fixedBytes[1] as string, type);
    if (size < 1 || size > 32) throw new Error(`ABI fixed bytes type is invalid: ${type}`);
    return { kind: 'fixedBytes', size };
  }
  throw new Error(`ABI type is not supported: ${type}`);
}

function parseArrayLength(text: string, type: string): number {
  const value = parseLength(text, type);
  if (value < 1 || value > MAX_ARRAY_LENGTH) throw new Error(`ABI array type is invalid: ${type}`);
  return value;
}

function parseLength(text: string, type: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(text)) throw new Error(`ABI type is invalid: ${type}`);
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error(`ABI type is invalid: ${type}`);
  return value;
}

export function isDynamic(type: AbiType): boolean {
  if (type.kind === 'bytes' || type.kind === 'string') return true;
  if (type.kind === 'array') return type.length === null || isDynamic(type.element);
  return false;
}

export function staticSize(type: AbiType): number {
  if (type.kind === 'array') return (type.length ?? 0) * staticSize(type.element);
  return 32;
}

export function parseSignature(signature: string): AbiSignature {
  const match = ABI_SIGNATURE.exec(signature.trim());
  if (!match) throw new Error('ABI signature is invalid');
  const name = match[1] as string;
  const body = (match[2] as string).trim();
  if (body === '') return { name, types: [] };
  const types = body.split(',').map((type) => type.trim());
  for (const type of types) parseType(type);
  return { name, types };
}


/** Parse a manifest `returns` declaration (comma-separated, optional parentheses). */
export function parseReturnTypes(returns: string): string[] {
  if (typeof returns !== 'string') throw new Error('ABI return types are invalid');
  const wrapped = returns.startsWith('(') || returns.endsWith(')');
  if (wrapped && !(returns.startsWith('(') && returns.endsWith(')'))) {
    throw new Error('ABI return types are invalid');
  }
  const body = wrapped ? returns.slice(1, -1) : returns;
  return parseSignature(`result(${body})`).types;
}

