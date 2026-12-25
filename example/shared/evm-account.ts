import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  bytesToHex, concatBytes, hexToBytes, utf8ToBytes,
} from '@noble/hashes/utils.js';

type JsonRecord = Record<string, unknown>;
type RlpInput = Uint8Array | RlpInput[];

export interface DemoTransaction {
  to?: string;
  value?: string;
  data?: string;
  gas?: string;
  gasPrice?: string;
  nonce?: string;
  chainId?: string;
}

export interface DemoBalance {
  wei: bigint;
  hex: string;
  display: string;
}

const ZERO = new Uint8Array();
const HEX = /^0x[0-9a-fA-F]*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const encoder = new TextEncoder();

function record(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} is invalid`);
  return value as JsonRecord;
}

function hexBytes(value: unknown, label: string): Uint8Array {
  if (typeof value !== 'string' || !HEX.test(value) || value.length % 2 !== 0) {
    throw new Error(`${label} is invalid`);
  }
  return hexToBytes(value.slice(2));
}

function quantity(value: unknown, fallback: bigint): bigint {
  if (value === undefined || value === '') return fallback;
  try {
    const parsed = typeof value === 'bigint'
      ? value
      : typeof value === 'number'
        ? BigInt(value)
        : BigInt(String(value));
    if (parsed < 0n) throw new Error('negative');
    return parsed;
  } catch {
    throw new Error('Transaction quantity is invalid');
  }
}

function intBytes(value: bigint): Uint8Array {
  if (value === 0n) return ZERO;
  const hex = value.toString(16);
  return hexToBytes(hex.length % 2 ? `0${hex}` : hex);
}

function pad32(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 32) throw new Error('ABI value is too large');
  const out = new Uint8Array(32);
  out.set(bytes, 32 - bytes.length);
  return out;
}

function padRight32(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 32) throw new Error('ABI value is too large');
  const out = new Uint8Array(32);
  out.set(bytes);
  return out;
}

function rlpLength(offset: number, length: number): Uint8Array {
  if (length < 56) return Uint8Array.of(offset + length);
  const lengthBytes = intBytes(BigInt(length));
  return concatBytes(Uint8Array.of(offset + 55 + lengthBytes.length), lengthBytes);
}

function rlpEncode(value: RlpInput): Uint8Array {
  if (Array.isArray(value)) {
    const payload = concatBytes(...value.map(rlpEncode));
    return concatBytes(rlpLength(0xc0, payload.length), payload);
  }
  if (value.length === 1 && value[0]! < 0x80) return value;
  return concatBytes(rlpLength(0x80, value.length), value);
}

function messageBytes(message: string): Uint8Array {
  return HEX.test(message) && message.length % 2 === 0
    ? hexToBytes(message.slice(2))
    : encoder.encode(message);
}

function checksumAddress(address: string): string {
  const lower = address.toLowerCase().slice(2);
  const hash = bytesToHex(keccak_256(utf8ToBytes(lower)));
  let out = '0x';
  for (let index = 0; index < lower.length; index++) {
    out += Number.parseInt(hash[index]!, 16) >= 8 ? lower[index]!.toUpperCase() : lower[index];
  }
  return out;
}

function addressBytes(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !ADDRESS.test(value)) throw new Error('Transaction recipient is invalid');
  return hexToBytes(value.slice(2));
}

function formatBalance(wei: bigint): string {
  const whole = wei / 10n ** 18n;
  const fraction = (wei % 10n ** 18n).toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function hashType(primary: string, types: JsonRecord): string {
  const fields = types[primary];
  if (!Array.isArray(fields)) throw new Error(`Typed data type ${primary} is invalid`);
  const dependencies = new Set<string>();
  const visit = (name: string): void => {
    const list = types[name];
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const type = String(record(item, 'Typed data field').type).replace(/\[\]$/, '');
      if (types[type] && !dependencies.has(type) && type !== primary) {
        dependencies.add(type);
        visit(type);
      }
    }
  };
  visit(primary);
  const encode = (name: string): string => {
    const list = types[name];
    if (!Array.isArray(list)) throw new Error(`Typed data type ${name} is invalid`);
    return `${name}(${list.map((item) => {
      const field = record(item, 'Typed data field');
      if (typeof field.name !== 'string' || typeof field.type !== 'string') {
        throw new Error('Typed data field is invalid');
      }
      return `${field.type} ${field.name}`;
    }).join(',')})`;
  };
  return [encode(primary), ...[...dependencies].sort().map(encode)].join('');
}

function encodeField(type: string, value: unknown, types: JsonRecord): Uint8Array {
  if (type.endsWith('[]')) {
    if (!Array.isArray(value)) throw new Error(`Typed data ${type} is invalid`);
    const item = type.slice(0, -2);
    return keccak_256(concatBytes(...value.map((entry) => encodeField(item, entry, types))));
  }
  if (types[type]) return hashStruct(type, record(value, `Typed data ${type}`), types);
  if (type === 'string') return keccak_256(utf8ToBytes(String(value ?? '')));
  if (type === 'bytes') return keccak_256(hexBytes(value, 'Typed data bytes'));
  if (type === 'bool') return pad32(Uint8Array.of(value ? 1 : 0));
  if (type === 'address') return pad32(addressBytes(value));
  if (/^u?int(?:[0-9]+)?$/.test(type)) return pad32(intBytes(quantity(value, 0n)));
  if (/^bytes[0-9]+$/.test(type)) return padRight32(hexBytes(value, `Typed data ${type}`));
  throw new Error(`Unsupported typed data type ${type}`);
}

function hashStruct(primary: string, value: JsonRecord, types: JsonRecord): Uint8Array {
  const fields = types[primary];
  if (!Array.isArray(fields)) throw new Error(`Typed data type ${primary} is invalid`);
  return keccak_256(concatBytes(
    keccak_256(utf8ToBytes(hashType(primary, types))),
    ...fields.map((item) => {
      const field = record(item, 'Typed data field');
      if (typeof field.name !== 'string' || typeof field.type !== 'string') {
        throw new Error('Typed data field is invalid');
      }
      return encodeField(field.type, value[field.name], types);
    }),
  ));
}

export interface DemoAccountReader {
  readonly address: string;
  balance(): DemoBalance;
  nonce(): string;
  call(data: string): string;
  estimateGas(transaction: JsonRecord): string;
}

/** Public-only account state; no private key or PRF output is retained. */
export class DemoPublicAccount implements DemoAccountReader {
  readonly address: string;
  #balanceWei: bigint;
  #nonce: bigint;

  constructor(address: string, balanceWei = 2_500_000_000_000_000_000n, nonce = 0n) {
    if (!ADDRESS.test(address)) throw new Error('Demo account address is invalid');
    this.address = checksumAddress(address);
    this.#balanceWei = balanceWei;
    this.#nonce = nonce;
  }

  balance(): DemoBalance {
    return {
      wei: this.#balanceWei,
      hex: `0x${this.#balanceWei.toString(16).padStart(64, '0')}`,
      display: formatBalance(this.#balanceWei),
    };
  }

  nonce(): string {
    return `0x${this.#nonce.toString(16)}`;
  }

  call(data: string): string {
    hexBytes(data, 'Call data');
    return this.balance().hex;
  }

  estimateGas(transaction: JsonRecord): string {
    const data = transaction.data === undefined ? ZERO : hexBytes(transaction.data, 'Transaction data');
    return `0x${(21_000 + data.length * 16).toString(16)}`;
  }
}

/** In-memory EVM account; passkey-derived keys never leave memory. */
export class DemoEvmAccount implements DemoAccountReader {
  readonly key: Uint8Array;
  readonly address: string;
  #balanceWei: bigint;
  #nonce: bigint;

  constructor(key: Uint8Array, balanceWei = 2_500_000_000_000_000_000n, nonce = 0n) {
    if (key.length !== 32) throw new Error('Demo account key must be 32 bytes');
    this.key = Uint8Array.from(key);
    const publicKey = secp256k1.getPublicKey(this.key, false).slice(1);
    this.address = checksumAddress(`0x${bytesToHex(keccak_256(publicKey).slice(-20))}`);
    this.#balanceWei = balanceWei;
    this.#nonce = nonce;
  }

  dispose(): void {
    this.key.fill(0);
  }

  balance(): DemoBalance {
    return {
      wei: this.#balanceWei,
      hex: `0x${this.#balanceWei.toString(16).padStart(64, '0')}`,
      display: formatBalance(this.#balanceWei),
    };
  }

  nonce(): string {
    return `0x${this.#nonce.toString(16)}`;
  }

  #signDigest(digest: Uint8Array): { signature: string; r: Uint8Array; s: Uint8Array } {
    const raw = secp256k1.sign(digest, this.key, {
      format: 'recovered', lowS: true, prehash: false, extraEntropy: false,
    });
    const recovery = raw[0]!;
    if (recovery > 1) throw new Error('Demo signature recovery is invalid');
    const r = raw.slice(1, 33);
    const s = raw.slice(33, 65);
    return {
      signature: `0x${bytesToHex(r)}${bytesToHex(s)}${(27 + recovery).toString(16)}`,
      r,
      s,
    };
  }

  personalSign(message: string): string {
    const bytes = messageBytes(message);
    const prefix = encoder.encode(`\x19Ethereum Signed Message:\n${bytes.length}`);
    return this.#signDigest(keccak_256(concatBytes(prefix, bytes))).signature;
  }

  signTypedData(value: unknown): string {
    const payload = record(value, 'Typed data');
    const types = record(payload.types, 'Typed data types');
    if (typeof payload.primaryType !== 'string') throw new Error('Typed data primary type is invalid');
    const domain = record(payload.domain, 'Typed data domain');
    const message = record(payload.message, 'Typed data message');
    if (!types.EIP712Domain) throw new Error('Typed data domain type is required');
    const digest = keccak_256(concatBytes(
      Uint8Array.of(0x19, 0x01),
      hashStruct('EIP712Domain', domain, types),
      hashStruct(payload.primaryType, message, types),
    ));
    return this.#signDigest(digest).signature;
  }

  call(data: string): string {
    hexBytes(data, 'Call data');
    return this.balance().hex;
  }

  estimateGas(transaction: JsonRecord): string {
    const data = transaction.data === undefined ? ZERO : hexBytes(transaction.data, 'Transaction data');
    return `0x${(21_000 + data.length * 16).toString(16)}`;
  }

  sendTransaction(value: unknown): string {
    const transaction = record(value, 'Transaction') as DemoTransaction;
    const to = transaction.to === undefined ? ZERO : addressBytes(transaction.to);
    const data = transaction.data === undefined ? ZERO : hexBytes(transaction.data, 'Transaction data');
    const valueWei = quantity(transaction.value, 0n);
    const gasLimit = quantity(transaction.gas, 21_000n);
    const gasPrice = quantity(transaction.gasPrice, 1_000_000_000n);
    const nonce = quantity(transaction.nonce, this.#nonce);
    const chainId = quantity(transaction.chainId, 1n);
    if (valueWei > this.#balanceWei) throw new Error('Insufficient demo balance');

    const base = [
      intBytes(nonce), intBytes(gasPrice), intBytes(gasLimit), to, intBytes(valueWei), data,
    ];
    const unsigned = [
      ...base, intBytes(chainId), ZERO, ZERO,
    ];
    const digest = keccak_256(rlpEncode(unsigned));
    const signed = this.#signDigest(digest);
    const v = chainId * 2n + 35n + BigInt(Number.parseInt(signed.signature.slice(-2), 16) - 27);
    const raw = rlpEncode([
      ...base, intBytes(v), intBytes(BigInt(`0x${bytesToHex(signed.r)}`)),
      intBytes(BigInt(`0x${bytesToHex(signed.s)}`)),
    ]);
    this.#balanceWei -= valueWei;
    this.#nonce = nonce + 1n;
    return `0x${bytesToHex(keccak_256(raw))}`;
  }
}
