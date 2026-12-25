import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { hashTypedData } from 'viem';
import { canonicalCid } from './value.ts';
import type {
  Address,
  ManifestEnvelope,
  Signature,
} from './model.ts';

const DOMAIN_NAME = 'ERC-X Manifest';
const DOMAIN_VERSION = '1';
const PREIMAGE_PREFIX = 'ercx-manifest-v1:';

function fail(message: string): never {
  throw new Error(message);
}

/** Statement signed by every manifest signature: the root CID, not the envelope CID. */
export function manifestSigningMessage(rootCid: string): string {
  return `${PREIMAGE_PREFIX}${canonicalCid(rootCid)}`;
}

/**
 * EIP-712 digest for `Manifest(string root)` with domain
 * `{ name: "ERC-X Manifest", version: "1", chainId? }`.
 */
export function manifestEip712Digest(rootCid: string, chainId?: number): Uint8Array {
  const root = canonicalCid(rootCid);
  if (chainId !== undefined && (!Number.isSafeInteger(chainId) || chainId <= 0)) {
    fail('Manifest chainId is invalid');
  }
  const digest = hashTypedData({
    domain: {
      name: DOMAIN_NAME,
      version: DOMAIN_VERSION,
      ...(chainId === undefined ? {} : { chainId: BigInt(chainId) }),
    },
    types: { Manifest: [{ name: 'root', type: 'string' }] },
    primaryType: 'Manifest',
    message: { root },
  });
  return hexToBytes(digest.slice(2));
}

interface SignatureAccount {
  kind: 'eip155' | 'nostr';
  chainId?: number;
  address?: Address;
  pubkey?: string;
}

/** Parse the CAIP-10 signer. Returns undefined for an unsupported namespace. */
function signatureAccount(signature: Signature): SignatureAccount | undefined {
  const eip155 = /^eip155:(0|[1-9][0-9]*):(0x[0-9a-fA-F]{40})$/.exec(signature.signer);
  if (eip155) {
    const chainId = Number(eip155[1]);
    if (!Number.isSafeInteger(chainId) || chainId < 1) return undefined;
    return { kind: 'eip155', chainId, address: eip155[2] as Address };
  }
  const nostr = /^nostr:1237:([0-9a-f]{64})$/.exec(signature.signer);
  if (nostr) return { kind: 'nostr', pubkey: nostr[1]! };
  return undefined;
}

/** Verify a Nostr BIP-340 signature over SHA-256 of the root statement. */
export function verifyNostrManifestSignature(
  signature: Signature,
  rootCid: string,
): boolean {
  const account = signatureAccount(signature);
  if (account?.kind !== 'nostr' || !account.pubkey) return false;
  const digest = sha256(utf8ToBytes(manifestSigningMessage(rootCid)));
  try {
    return schnorr.verify(hexToBytes(signature.signature), digest, hexToBytes(account.pubkey));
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
  const account = signatureAccount(signature);
  if (!account) fail('Manifest signature namespace is unsupported');
  if (account.kind === 'nostr') {
    if (!verifyNostrManifestSignature(signature, root)) {
      fail('Manifest Nostr signature is invalid');
    }
    return { signature, method: 'nostr' };
  }

  const expected = account.address!.toLowerCase();
  try {
    const recovered = recoverManifestSigner(root, account.chainId, signature.signature);
    if (recovered.toLowerCase() === expected) return { signature, method: 'eoa' };
  } catch {
    // A contract signature need not be recoverable; ERC-1271 handles it below.
  }

  if (options.erc1271 !== undefined) {
    const digest = manifestEip712Digest(root, account.chainId);
    const valid = await options.erc1271.isValidSignature({
      chainId: account.chainId!,
      signer: account.address!,
      digest,
      digestHex: `0x${bytesToHex(digest)}`,
      signature: signature.signature as `0x${string}`,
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
