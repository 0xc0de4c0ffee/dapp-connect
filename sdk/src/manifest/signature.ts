import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { canonicalCid } from './codec.ts';
import type {
  Address,
  ManifestEnvelope,
  Signature,
} from './model.ts';

const UTF8 = new TextEncoder();
const DOMAIN_NAME = 'ERC-X Manifest';
const DOMAIN_VERSION = '1';
const MANIFEST_TYPE = 'Manifest(string root)';
const PREIMAGE_PREFIX = 'ercx-manifest-v1:';

function fail(message: string): never {
  throw new Error(message);
}

/** Statement signed by every manifest signature: the root CID, not the envelope CID. */
export function manifestSigningMessage(rootCid: string): string {
  return `${PREIMAGE_PREFIX}${canonicalCid(rootCid)}`;
}

function uint256(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value <= 0) fail('Manifest chainId is invalid');
  let rest = BigInt(value);
  const out = new Uint8Array(32);
  for (let index = 31; index >= 0; index--) {
    out[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if (rest !== 0n) fail('Manifest chainId is invalid');
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function hashText(value: string): Uint8Array {
  return keccak_256(UTF8.encode(value));
}

/**
 * EIP-712 digest for `Manifest(string root)` with domain
 * `{ name: "ERC-X Manifest", version: "1", chainId? }`.
 */
export function manifestEip712Digest(rootCid: string, chainId?: number): Uint8Array {
  const root = canonicalCid(rootCid);
  const domainType = chainId === undefined
    ? 'EIP712Domain(string name,string version)'
    : 'EIP712Domain(string name,string version,uint256 chainId)';
  const domainParts = [
    hashText(domainType),
    hashText(DOMAIN_NAME),
    hashText(DOMAIN_VERSION),
  ];
  if (chainId !== undefined) domainParts.push(uint256(chainId));
  const domainSeparator = keccak_256(concat(domainParts));

  const structHash = keccak_256(concat([hashText(MANIFEST_TYPE), hashText(root)]));
  return keccak_256(concat([Uint8Array.from([0x19, 0x01]), domainSeparator, structHash]));
}

/** Verify a Nostr BIP-340 signature over SHA-256 of the root statement. */
export function verifyNostrManifestSignature(
  signature: Extract<Signature, { type: 'nostr' }>,
  rootCid: string,
): boolean {
  const digest = sha256(UTF8.encode(manifestSigningMessage(rootCid)));
  try {
    return schnorr.verify(hexToBytes(signature.signature), digest, hexToBytes(signature.signer));
  } catch {
    return false;
  }
}

/** Recover the EOA address from a 65-byte `r || s || v` EIP-712 signature. */
export function recoverManifestSigner(rootCid: string, chainId: number | undefined, signature: string): Address {
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(signature)) fail('Manifest Ethereum signature is invalid');
  const bytes = hexToBytes(signature.slice(2));
  if (bytes.length !== 65) fail('Manifest Ethereum signature is invalid');
  const v = bytes[64]!;
  const recovery = v === 27 || v === 28 ? v - 27 : v;
  if (recovery !== 0 && recovery !== 1) fail('Manifest Ethereum signature is invalid');

  const recoverable = new Uint8Array(65);
  recoverable[0] = recovery;
  recoverable.set(bytes.subarray(0, 64), 1);
  const digest = manifestEip712Digest(rootCid, chainId);
  try {
    const parsed = secp256k1.Signature.fromBytes(recoverable, 'recovered');
    if (parsed.hasHighS()) fail('Manifest Ethereum signature is invalid');
    const point = parsed.recoverPublicKey(digest);
    const publicKey = point.toBytes(false);
    return `0x${bytesToHex(keccak_256(publicKey.subarray(1))).slice(-40)}` as Address;
  } catch {
    fail('Manifest Ethereum signature is invalid');
  }
}

/** ERC-1271 hook. Implementations may read chain state; this module never does. */
export interface Erc1271Request {
  chainId: number;
  signer: Address;
  digest: Uint8Array;
  digestHex: `0x${string}`;
  signature: `0x${string}`;
  rootCid: string;
}

export interface Erc1271Verifier {
  isValidSignature(request: Erc1271Request): boolean | Promise<boolean>;
}

export interface VerifyManifestSignatureOptions {
  erc1271?: Erc1271Verifier;
}

export type ManifestSignatureMethod = 'nostr' | 'eoa' | 'erc1271';

export interface VerifiedManifestSignature {
  signature: Signature;
  method: ManifestSignatureMethod;
}

/** Verify one envelope signature. Only the injected ERC-1271 hook may touch state. */
export async function verifyManifestSignature(
  signature: Signature,
  rootCid: string,
  options: VerifyManifestSignatureOptions = {},
): Promise<VerifiedManifestSignature> {
  const root = canonicalCid(rootCid);
  if (signature.type === 'nostr') {
    if (!verifyNostrManifestSignature(signature, root)) {
      fail('Manifest Nostr signature is invalid');
    }
    return { signature, method: 'nostr' };
  }

  const expected = signature.signer.toLowerCase();
  try {
    const recovered = recoverManifestSigner(root, signature.chainId, signature.signature);
    if (recovered.toLowerCase() === expected) return { signature, method: 'eoa' };
  } catch {
    // A contract signature need not be recoverable; ERC-1271 handles it below.
  }

  if (signature.chainId !== undefined && options.erc1271 !== undefined) {
    const digest = manifestEip712Digest(root, signature.chainId);
    const valid = await options.erc1271.isValidSignature({
      chainId: signature.chainId,
      signer: signature.signer,
      digest,
      digestHex: `0x${bytesToHex(digest)}`,
      signature: signature.signature,
      rootCid: root,
    });
    if (valid) return { signature, method: 'erc1271' };
  }

  fail('Manifest Ethereum signature is invalid');
}

/**
 * Verify 1..16 signatures. One invalid entry rejects the envelope. An absent
 * `signatures` member yields no signer authentication.
 */
export async function verifyManifestSignatures(
  envelope: ManifestEnvelope,
  rootCid: string,
  options: VerifyManifestSignatureOptions = {},
): Promise<VerifiedManifestSignature[]> {
  const root = canonicalCid(rootCid);
  if (envelope.root['/'] !== root) fail('Manifest signature root does not match envelope');
  if (envelope.signatures === undefined) return [];
  if (envelope.signatures.length < 1 || envelope.signatures.length > 16) {
    fail('Manifest signatures are invalid');
  }
  const verified: VerifiedManifestSignature[] = [];
  for (const signature of envelope.signatures) {
    verified.push(await verifyManifestSignature(signature, root, options));
  }
  return verified;
}
