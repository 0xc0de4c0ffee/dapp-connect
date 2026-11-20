/** Minimal strict ABI codec: values, dynamic offsets, and function selectors. */

import { keccak_256 } from '@noble/hashes/sha3.js';

export interface AbiSignature {
  name: string;
  types: string[];
}

type AbiType =
  | { kind: 'uint'; bits: number }
  | { kind: 'int'; bits: number }
  | { kind: 'address' }
  | { kind: 'bool' }
  | { kind: 'fixedBytes'; size: number }
  | { kind: 'bytes' }
  | { kind: 'string' }
  | { kind: 'array'; length: number | null; element: AbiType };

const SIGNATURE = /^([A-Za-z_$][A-Za-z0-9_$]*)\((.*)\)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;
const ARRAY_SUFFIX = /^(.*)\[(\d*)\]$/;
const MAX_STRING = 65_536;
const MAX_ARRAY_LENGTH = 65_536;
const MAX_ABI_BYTES = 2 * 1_048_576;

function parseType(type: string): AbiType {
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
      element: parseType(inner),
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

function isDynamic(type: AbiType): boolean {
  if (type.kind === 'bytes' || type.kind === 'string') return true;
  if (type.kind === 'array') return type.length === null || isDynamic(type.element);
  return false;
}

function staticSize(type: AbiType): number {
  if (type.kind === 'array') return (type.length ?? 0) * staticSize(type.element);
  return 32;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) {
    size += part.length;
    if (size > MAX_ABI_BYTES) throw new Error('ABI data is too large');
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function word(value: bigint): Uint8Array {
  return hexBytes(`0x${value.toString(16).padStart(64, '0')}`);
}

function hexBytes(value: string): Uint8Array {
  const bytes = new Uint8Array((value.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(value.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return bytes;
}

function bytesHex(value: Uint8Array): string {
  let out = '0x';
  for (const byte of value) out += byte.toString(16).padStart(2, '0');
  return out;
}

function padRight(value: Uint8Array): Uint8Array {
  const size = Math.ceil(value.length / 32) * 32;
  const out = new Uint8Array(size);
  out.set(value);
  return out;
}

function integerValue(value: unknown, type: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) return BigInt(value);
  throw new Error(`ABI ${type} value must be an integer`);
}

function encodeInteger(type: AbiType & { kind: 'uint' | 'int' }, value: unknown): Uint8Array {
  const number = integerValue(value, `${type.kind}${type.bits}`);
  if (type.kind === 'uint') {
    if (number < 0n || number >= 1n << BigInt(type.bits)) throw new Error('ABI uint value is out of range');
    return word(number);
  }
  const limit = 1n << BigInt(type.bits - 1);
  if (number < -limit || number >= limit) throw new Error('ABI int value is out of range');
  return word(number < 0n ? number + (1n << 256n) : number);
}

function encodeSequence(types: readonly AbiType[], values: readonly unknown[]): Uint8Array {
  if (types.length !== values.length) throw new Error('ABI argument count does not match signature');
  let headSize = 0;
  for (const type of types) {
    headSize += isDynamic(type) ? 32 : staticSize(type);
    if (!Number.isSafeInteger(headSize) || headSize > MAX_ABI_BYTES) {
      throw new Error('ABI data is too large');
    }
  }
  const heads: Uint8Array[] = [];
  const tails: Uint8Array[] = [];
  let tailSize = 0;
  for (let i = 0; i < types.length; i++) {
    const type = types[i] as AbiType;
    if (isDynamic(type)) {
      heads.push(word(BigInt(headSize + tailSize)));
      const tail = encodeValue(type, values[i]);
      tails.push(tail);
      tailSize += tail.length;
      if (headSize + tailSize > MAX_ABI_BYTES) throw new Error('ABI data is too large');
    } else {
      heads.push(encodeValue(type, values[i]));
    }
  }
  return concat([...heads, ...tails]);
}

function encodeValue(type: AbiType, value: unknown): Uint8Array {
  switch (type.kind) {
    case 'uint':
    case 'int':
      return encodeInteger(type, value);
    case 'address':
      if (typeof value !== 'string' || !ADDRESS.test(value)) throw new Error('ABI address value is invalid');
      return word(BigInt(value));
    case 'bool':
      if (typeof value !== 'boolean') throw new Error('ABI bool value is invalid');
      return word(value ? 1n : 0n);
    case 'fixedBytes': {
      const expected = 2 + type.size * 2;
      if (typeof value !== 'string' || !HEX_BYTES.test(value) || value.length !== expected) {
        throw new Error(`ABI bytes${type.size} value is invalid`);
      }
      return padRight(hexBytes(value));
    }
    case 'bytes':
      if (typeof value !== 'string' || !HEX_BYTES.test(value)) throw new Error('ABI bytes value is invalid');
      return concat([word(BigInt((value.length - 2) / 2)), padRight(hexBytes(value))]);
    case 'string': {
      if (typeof value !== 'string') throw new Error('ABI string value is invalid');
      if (value.length > MAX_STRING) throw new Error('ABI string value is too long');
      const bytes = new TextEncoder().encode(value);
      return concat([word(BigInt(bytes.length)), padRight(bytes)]);
    }
    case 'array': {
      if (!Array.isArray(value)) throw new Error('ABI array value is invalid');
      if (value.length > MAX_ARRAY_LENGTH) throw new Error('ABI array value is too large');
      if (type.length !== null && value.length !== type.length) {
        throw new Error('ABI fixed array length does not match type');
      }
      const elements = value.map(() => type.element);
      const body = encodeSequence(elements, value);
      return type.length === null ? concat([word(BigInt(value.length)), body]) : body;
    }
  }
}

function decodeWord(bytes: Uint8Array, offset: number): bigint {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 32 !== 0 || offset + 32 > bytes.length) {
    throw new Error('ABI word is out of bounds');
  }
  let value = 0n;
  for (const byte of bytes.subarray(offset, offset + 32)) value = (value << 8n) | BigInt(byte);
  return value;
}

function decodeSequence(types: readonly AbiType[], bytes: Uint8Array, base: number): [unknown[], number] {
  let headSize = 0;
  for (const type of types) {
    const size = isDynamic(type) ? 32 : staticSize(type);
    if (!Number.isSafeInteger(size) || headSize + size > bytes.length - base) {
      throw new Error('ABI head is out of bounds');
    }
    headSize += size;
  }
  const values: unknown[] = [];
  let head = base;
  let tail = base + headSize;
  for (const type of types) {
    if (isDynamic(type)) {
      const offset = decodeWord(bytes, head);
      if (offset !== BigInt(tail - base)) throw new Error('ABI dynamic offset is invalid');
      const [value, end] = decodeValue(type, bytes, tail);
      values.push(value);
      tail = end;
      head += 32;
    } else {
      const [value, end] = decodeValue(type, bytes, head);
      values.push(value);
      head = end;
    }
  }
  return [values, tail];
}

function decodeValue(type: AbiType, bytes: Uint8Array, offset: number): [unknown, number] {
  switch (type.kind) {
    case 'uint':
    case 'int': {
      const raw = decodeWord(bytes, offset);
      if (type.kind === 'uint') {
        if (type.bits < 256 && raw >= 1n << BigInt(type.bits)) throw new Error('ABI uint is not canonical');
        return [raw, offset + 32];
      }
      const sign = 1n << BigInt(type.bits - 1);
      if (type.bits < 256) {
        const high = raw >> BigInt(type.bits);
        const negative = (raw & sign) !== 0n;
        if (high !== (negative ? (1n << BigInt(256 - type.bits)) - 1n : 0n)) {
          throw new Error('ABI int is not canonical');
        }
      }
      return [(raw & sign) === 0n ? raw : raw - (1n << 256n), offset + 32];
    }
    case 'address': {
      const raw = decodeWord(bytes, offset);
      if (raw >= 1n << 160n) throw new Error('ABI address is not canonical');
      return [`0x${raw.toString(16).padStart(40, '0')}`, offset + 32];
    }
    case 'bool': {
      const raw = decodeWord(bytes, offset);
      if (raw > 1n) throw new Error('ABI bool is not canonical');
      return [raw === 1n, offset + 32];
    }
    case 'fixedBytes': {
      decodeWord(bytes, offset);
      for (const byte of bytes.subarray(offset + type.size, offset + 32)) {
        if (byte !== 0) throw new Error('ABI fixed bytes padding is invalid');
      }
      return [bytesHex(bytes.subarray(offset, offset + type.size)), offset + 32];
    }
    case 'bytes':
    case 'string': {
      const length = decodeWord(bytes, offset);
      if (length > BigInt(bytes.length)) throw new Error('ABI dynamic length is out of bounds');
      const size = Number(length);
      const start = offset + 32;
      const padded = Math.ceil(size / 32) * 32;
      if (start + padded > bytes.length) throw new Error('ABI dynamic value is out of bounds');
      for (const byte of bytes.subarray(start + size, start + padded)) {
        if (byte !== 0) throw new Error('ABI dynamic padding is invalid');
      }
      const value = bytes.subarray(start, start + size);
      if (type.kind === 'bytes') return [bytesHex(value), start + padded];
      try {
        return [new TextDecoder('utf-8', { fatal: true }).decode(value), start + padded];
      } catch {
        throw new Error('ABI string is not valid UTF-8');
      }
    }
    case 'array': {
      let length = type.length;
      let start = offset;
      if (length === null) {
        const size = decodeWord(bytes, start);
        if (size > BigInt(Math.floor((bytes.length - start - 32) / 32))) {
          throw new Error('ABI array length is out of bounds');
        }
        length = Number(size);
        start += 32;
      }
      const elements = new Array<AbiType>(length).fill(type.element);
      const [values, end] = decodeSequence(elements, bytes, start);
      return [values, end];
    }
  }
}

export function decodeArgs(types: readonly string[], data: string): unknown[] {
  if (typeof data !== 'string' || !HEX_BYTES.test(data) || data.length > 2 + MAX_ABI_BYTES * 2) {
    throw new Error('ABI data must be even-length hex of at most 2 MiB');
  }
  const bytes = hexBytes(data);
  const [values, end] = decodeSequence(types.map(parseType), bytes, 0);
  if (end !== bytes.length) throw new Error('ABI data has unreferenced trailing bytes');
  return values;
}

export function parseSignature(signature: string): AbiSignature {
  const match = SIGNATURE.exec(signature.trim());
  if (!match) throw new Error('ABI signature is invalid');
  const name = match[1] as string;
  const body = (match[2] as string).trim();
  if (body === '') return { name, types: [] };
  const types = body.split(',').map((type) => type.trim());
  for (const type of types) parseType(type);
  return { name, types };
}

export function encodeArgs(types: readonly string[], args: readonly unknown[]): string {
  const parsed = types.map(parseType);
  if (parsed.length !== args.length) throw new Error('ABI argument count does not match signature');
  const encoded = encodeSequence(parsed, args);
  if (encoded.length > MAX_ABI_BYTES) throw new Error('ABI data is too large');
  return bytesHex(encoded);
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

/** Decode a manifest `returns` declaration (comma-separated, optional parentheses). */
export function decodeFunctionResult(returns: string, data: string): unknown[] {
  return decodeArgs(parseReturnTypes(returns), data);
}

export function encodeFunctionCall(signature: string, args: readonly unknown[]): string {
  const { name, types } = parseSignature(signature);
  const selector = keccak_256(new TextEncoder().encode(`${name}(${types.join(',')})`));
  return bytesHex(selector.subarray(0, 4)) + encodeArgs(types, args).slice(2);
}

export function argsHash(signature: string, args: readonly unknown[]): string {
  const { types } = parseSignature(signature);
  return bytesHex(keccak_256(hexBytes(encodeArgs(types, args))));
}
