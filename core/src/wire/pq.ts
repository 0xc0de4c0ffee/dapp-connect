/**
 * Algorithm-agile post-quantum KEM helpers, key commitments, and hybrid SHAKE256
 * combiner (FIPS 202/203, NIST SP 800-227, draft-irtf-cfrg-hybrid-kems) for
 * Dapp Connect `connect=v1`.
 */

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha3_256, shake256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { ml_kem768, ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { decodeBase64Url, encodeBase64Url } from './base64url.ts';

export const PQ_SUITES = ['ml-kem-768', 'ml-kem-1024'] as const;
export type PqSuite = (typeof PQ_SUITES)[number];
export const PQ_FRAME_VERSION = 1;
export const PQ_NONCE_BYTES = 24;
export const PQ_TAG_BYTES = 16;

export interface PqSuiteSpec {
  readonly suite: PqSuite;
  readonly publicKeyBytes: number;
  readonly secretKeyBytes: number;
  readonly cipherTextBytes: number;
  readonly sharedSecretBytes: number;
}

const SUITE_SPECS: Record<PqSuite, PqSuiteSpec> = {
  'ml-kem-768': {
    suite: 'ml-kem-768',
    publicKeyBytes: 1_184,
    secretKeyBytes: 2_400,
    cipherTextBytes: 1_088,
    sharedSecretBytes: 32,
  },
  'ml-kem-1024': {
    suite: 'ml-kem-1024',
    publicKeyBytes: 1_568,
    secretKeyBytes: 3_168,
    cipherTextBytes: 1_568,
    sharedSecretBytes: 32,
  },
};

const KEMS = {
  'ml-kem-768': ml_kem768,
  'ml-kem-1024': ml_kem1024,
} as const;

const DIGEST_DOMAIN_PREFIX = 'ercx-pq-key-v1:';
const MERKLE_LEAF_PREFIX = new Uint8Array([0x00]);
const MERKLE_NODE_PREFIX = new Uint8Array([0x01]);
const HKDF_INFO_PREFIX = 'ercx-pq-v1:';
const encoder = new TextEncoder();

export function isPqSuite(value: unknown): value is PqSuite {
  return typeof value === 'string' && Object.hasOwn(SUITE_SPECS, value);
}

export function pqSuiteSpec(suite: PqSuite): PqSuiteSpec {
  if (!isPqSuite(suite)) throw new Error('PQ suite is unsupported');
  return SUITE_SPECS[suite];
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const array of arrays) total += array.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const array of arrays) {
    out.set(array, offset);
    offset += array.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function leafDigestBytes(suite: PqSuite, publicKey: Uint8Array): Uint8Array {
  const spec = pqSuiteSpec(suite);
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== spec.publicKeyBytes) {
    throw new Error('PQ public key length is invalid');
  }
  return sha3_256(concatBytes(
    MERKLE_LEAF_PREFIX,
    encoder.encode(`${DIGEST_DOMAIN_PREFIX}${suite}:`),
    publicKey,
  ));
}

function merkleNodeBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha3_256(concatBytes(MERKLE_NODE_PREFIX, left, right));
}

/**
 * Compute a compact 32-byte domain-separated base64url key commitment (43 chars)
 * for QR invitation URIs (`pqk=`).
 */
export function pqKeyDigest(suite: PqSuite, publicKey: Uint8Array): string {
  return encodeBase64Url(leafDigestBytes(suite, publicKey));
}

/** Compute the 32-byte domain-separated leaf commitment as 64 lowercase hex chars. */
export function pqKeyDigestHex(suite: PqSuite, publicKey: Uint8Array): string {
  return bytesToHex(leafDigestBytes(suite, publicKey));
}

/** Verify a PQ public key against a 64-char hex leaf commitment. */
export function verifyPqKeyDigestHex(
  suite: PqSuite,
  publicKey: Uint8Array,
  digestHex: string,
): boolean {
  if (typeof digestHex !== 'string' || !/^[0-9a-f]{64}$/.test(digestHex)) return false;
  try {
    return equalBytes(leafDigestBytes(suite, publicKey), hexToBytes(digestHex));
  } catch {
    return false;
  }
}

/**
 * Compute an RFC 6962-style domain-separated binary Merkle root (`0x00` leaf,
 * `0x01` internal node, odd-tail promotion without leaf duplication) over an
 * ordered list of 32-byte suite leaf commitments. For 1 suite, returns the
 * leaf digest directly.
 */
export function pqMerkleRootHex(leafDigestsHex: readonly string[]): string {
  if (!leafDigestsHex.length) throw new Error('PQ commitment list is empty');
  let level: Uint8Array[] = leafDigestsHex.map((hex) => {
    if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) {
      throw new Error('PQ leaf digest is invalid');
    }
    return hexToBytes(hex);
  });
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      next.push(right === undefined ? left : merkleNodeBytes(left, right));
    }
    level = next;
  }
  return bytesToHex(level[0]!);
}

/** Generate the O(log2 N) sibling-hash inclusion proof for `index` in `leafDigestsHex`. */
export function pqMerkleProofHex(leafDigestsHex: readonly string[], index: number): string[] {
  if (!Number.isSafeInteger(index) || index < 0 || index >= leafDigestsHex.length) {
    throw new Error('PQ Merkle leaf index is invalid');
  }
  let level: Uint8Array[] = leafDigestsHex.map((hex) => {
    if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) {
      throw new Error('PQ leaf digest is invalid');
    }
    return hexToBytes(hex);
  });
  let idx = index;
  const proof: string[] = [];
  while (level.length > 1) {
    if (idx % 2 === 0) {
      if (idx + 1 < level.length) proof.push(bytesToHex(level[idx + 1]!));
    } else {
      proof.push(bytesToHex(level[idx - 1]!));
    }
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      next.push(right === undefined ? left : merkleNodeBytes(left, right));
    }
    level = next;
    idx = idx >> 1;
  }
  return proof;
}

/** Verify a chosen suite's revealed `ek` and O(log2 N) Merkle proof against the 64-byte URI root. */
export function verifyPqMerkleProofHex(
  suites: readonly PqSuite[],
  chosen: PqSuite,
  chosenPublicKey: Uint8Array,
  proofHex: readonly string[] | undefined,
  expectedRootHex: string,
): boolean {
  const index = suites.indexOf(chosen);
  if (index < 0 || typeof expectedRootHex !== 'string' || !/^[0-9a-f]{64}$/.test(expectedRootHex)) {
    return false;
  }
  const proof = proofHex ?? [];
  if (!Array.isArray(proof)) return false;
  try {
    let cur = leafDigestBytes(chosen, chosenPublicKey);
    let idx = index;
    let len = suites.length;
    let p = 0;
    while (len > 1) {
      if (idx % 2 === 0) {
        if (idx + 1 < len) {
          const sib = proof[p++];
          if (typeof sib !== 'string' || !/^[0-9a-f]{64}$/.test(sib)) return false;
          cur = merkleNodeBytes(cur, hexToBytes(sib));
        }
      } else {
        const sib = proof[p++];
        if (typeof sib !== 'string' || !/^[0-9a-f]{64}$/.test(sib)) return false;
        cur = merkleNodeBytes(hexToBytes(sib), cur);
      }
      idx = idx >> 1;
      len = (len + 1) >> 1;
    }
    if (p !== proof.length) return false;
    return equalBytes(cur, hexToBytes(expectedRootHex));
  } catch {
    return false;
  }
}

/** Validate a canonical 43-char base64url 32-byte PQ key commitment (`pqk=`). */
export function isPqKeyDigest(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 43) return false;
  try {
    return decodeBase64Url(value).length === 32;
  } catch {
    return false;
  }
}

/** Verify a PQ public key against a 43-char base64url commitment. */
export function verifyPqKeyDigest(
  suite: PqSuite,
  publicKey: Uint8Array,
  digest: string,
): boolean {
  if (!isPqKeyDigest(digest)) return false;
  try {
    const expected = decodeBase64Url(digest);
    const actual = decodeBase64Url(pqKeyDigest(suite, publicKey));
    return equalBytes(actual, expected);
  } catch {
    return false;
  }
}

export interface PqKeyPair {
  suite: PqSuite;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  digest: string;
}

export function generatePqKeyPair(suite: PqSuite, seed?: Uint8Array): PqKeyPair {
  pqSuiteSpec(suite);
  const { publicKey, secretKey } = seed === undefined
    ? KEMS[suite].keygen()
    : KEMS[suite].keygen(seed);
  return {
    suite,
    publicKey,
    secretKey,
    digest: pqKeyDigest(suite, publicKey),
  };
}

export function encapsulatePq(
  suite: PqSuite,
  publicKey: Uint8Array,
  seed?: Uint8Array,
): { cipherText: Uint8Array; sharedSecret: Uint8Array } {
  const spec = pqSuiteSpec(suite);
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== spec.publicKeyBytes) {
    throw new Error('PQ public key length is invalid');
  }
  return seed === undefined
    ? KEMS[suite].encapsulate(publicKey)
    : KEMS[suite].encapsulate(publicKey, seed);
}

export function decapsulatePq(
  suite: PqSuite,
  cipherText: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  const spec = pqSuiteSpec(suite);
  if (!(cipherText instanceof Uint8Array) || cipherText.length !== spec.cipherTextBytes) {
    throw new Error('PQ ciphertext length is invalid');
  }
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== spec.secretKeyBytes) {
    throw new Error('PQ secret key length is invalid');
  }
  return KEMS[suite].decapsulate(cipherText, secretKey);
}

export interface HybridKeyInput {
  suite: PqSuite;
  /** 32-byte out-of-band PSK (invitation secret) or previous epoch key material. */
  classicalSecret: Uint8Array;
  /** 32-byte ML-KEM shared secret (FIPS 203). */
  pqSecret: Uint8Array;
  /** 32-byte domain salt (optional distinct salt; defaults to 32 zero bytes if omitted). */
  salt?: Uint8Array;
  /** Transcript bytes binding suite, transport pubkeys, ek, and ct. */
  transcript: Uint8Array;
}

export interface HybridSessionKeys {
  inviterToResponder: Uint8Array;
  responderToInviter: Uint8Array;
}

/**
 * Derive directional 32-byte PQ session keys (`dkLen = 64`) via SHAKE256
 * (FIPS 202) for the inner PQ lock (ML-KEM + PSK/epoch chaining + transcript,
 * layered inside NIP-59 without stacking a redundant second curve).
 */
export function deriveHybridDirectionalKeys(input: HybridKeyInput): HybridSessionKeys {
  const spec = pqSuiteSpec(input.suite);
  if (!(input.classicalSecret instanceof Uint8Array) || input.classicalSecret.length !== 32) {
    throw new Error('classical shared secret must be 32 bytes');
  }
  if (!(input.pqSecret instanceof Uint8Array) || input.pqSecret.length !== spec.sharedSecretBytes) {
    throw new Error('PQ shared secret must be 32 bytes');
  }
  const salt = input.salt ?? new Uint8Array(32);
  if (!(salt instanceof Uint8Array) || salt.length !== 32) {
    throw new Error('hybrid KDF salt must be 32 bytes');
  }
  if (!(input.transcript instanceof Uint8Array) || input.transcript.length === 0) {
    throw new Error('hybrid KDF transcript is required');
  }
  const combined = concatBytes(
    encoder.encode(`${HKDF_INFO_PREFIX}${input.suite}:`),
    input.pqSecret,
    input.classicalSecret,
    salt,
    sha3_256(input.transcript),
  );
  const raw = shake256(combined, { dkLen: 64 });
  return {
    inviterToResponder: raw.slice(0, 32),
    responderToInviter: raw.slice(32, 64),
  };
}

/**
 * Derive a single 32-byte hybrid session key via SHAKE256 (first 32 bytes of
 * the directional schedule).
 */
export function deriveHybridKey(input: HybridKeyInput): Uint8Array {
  return deriveHybridDirectionalKeys(input).inviterToResponder;
}

/**
 * Seal an inner hybrid PQ payload using Noble XChaCha20-Poly1305 (no Web Crypto):
 * `[version=0x01 (1B) ‖ nonce (24B) ‖ ciphertext + 16B Poly1305 tag]`.
 */
export function sealPqFrame(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
  nonce: Uint8Array = randomBytes(PQ_NONCE_BYTES),
): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error('PQ AEAD key must be 32 bytes');
  }
  if (!(plaintext instanceof Uint8Array) || plaintext.length === 0) {
    throw new Error('PQ AEAD plaintext is required');
  }
  if (!(nonce instanceof Uint8Array) || nonce.length !== PQ_NONCE_BYTES) {
    throw new Error('PQ AEAD nonce must be 24 bytes');
  }
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  const frame = new Uint8Array(1 + PQ_NONCE_BYTES + ciphertext.length);
  frame[0] = PQ_FRAME_VERSION;
  frame.set(nonce, 1);
  frame.set(ciphertext, 1 + PQ_NONCE_BYTES);
  return frame;
}

/** Open and authenticate an inner hybrid PQ AEAD frame. */
export function openPqFrame(
  key: Uint8Array,
  frame: Uint8Array,
  aad?: Uint8Array,
): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error('PQ AEAD key must be 32 bytes');
  }
  if (!(frame instanceof Uint8Array) || frame.length < 1 + PQ_NONCE_BYTES + PQ_TAG_BYTES + 1) {
    throw new Error('PQ AEAD frame is invalid');
  }
  if (frame[0] !== PQ_FRAME_VERSION) {
    throw new Error('PQ AEAD frame version is unsupported');
  }
  const nonce = frame.subarray(1, 1 + PQ_NONCE_BYTES);
  const ciphertext = frame.subarray(1 + PQ_NONCE_BYTES);
  return xchacha20poly1305(key, nonce, aad).decrypt(ciphertext);
}

export interface PqConnectOffer {
  suite: PqSuite;
  ek: string;
  /** O(log2 N) Merkle sibling hashes (64-hex each) when URI advertised multiple PQ suites. */
  proof?: string[];
}

export interface PqAcceptReply {
  suite: PqSuite;
  ct: string;
}

export interface PqHandshakeContext {
  classicalSecret: Uint8Array;
  salt: Uint8Array;
  transcript: Uint8Array;
}

function closedPqObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('PQ handshake payload is invalid');
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set(keys);
  if (Object.keys(record).length !== keys.length ||
      Object.keys(record).some((key) => !allowed.has(key))) {
    throw new Error('PQ handshake payload is invalid');
  }
  return record;
}

/** Fail-closed suite selection: picks the first offered suite supported locally. */
export function selectPqSuite(
  offered: readonly PqSuite[],
  supported: readonly PqSuite[] = PQ_SUITES,
): PqSuite {
  if (!offered.length) throw new Error('PQ suite list is empty');
  const local = new Set(supported);
  for (const suite of offered) {
    if (isPqSuite(suite) && local.has(suite)) return suite;
  }
  throw new Error('no mutually supported PQ suite');
}

/** Create an ephemeral Responder-KeyGen offer for `session_connect` or `session_reconnect`. */
export function createPqConnectOffer(suite: PqSuite): {
  offer: PqConnectOffer;
  secretKey: Uint8Array;
} {
  const pair = generatePqKeyPair(suite);
  return {
    offer: { suite, ek: encodeBase64Url(pair.publicKey) },
    secretKey: pair.secretKey,
  };
}

/** Validate a peer PQ offer, encapsulate, and derive the hybrid session key for `Accept`. */
export function acceptPqConnectOffer(
  rawOffer: unknown,
  context: PqHandshakeContext,
): { reply: PqAcceptReply; sessionKey: Uint8Array } {
  const record = closedPqObject(rawOffer, ['suite', 'ek']);
  if (!isPqSuite(record.suite) || typeof record.ek !== 'string') {
    throw new Error('PQ offer is invalid');
  }
  const ek = decodeBase64Url(record.ek);
  const { cipherText, sharedSecret } = encapsulatePq(record.suite, ek);
  const sessionKey = deriveHybridKey({
    suite: record.suite,
    classicalSecret: context.classicalSecret,
    pqSecret: sharedSecret,
    salt: context.salt,
    transcript: concatBytes(context.transcript, sha3_256(cipherText)),
  });
  return {
    reply: { suite: record.suite, ct: encodeBase64Url(cipherText) },
    sessionKey,
  };
}

/** Validate a peer PQ reply, decapsulate, and derive the matching hybrid session key. */
export function completePqConnectOffer(
  suite: PqSuite,
  secretKey: Uint8Array,
  rawReply: unknown,
  context: PqHandshakeContext,
): Uint8Array {
  const record = closedPqObject(rawReply, ['suite', 'ct']);
  if (record.suite !== suite || typeof record.ct !== 'string') {
    throw new Error('PQ reply is invalid');
  }
  const ct = decodeBase64Url(record.ct);
  const sharedSecret = decapsulatePq(suite, ct, secretKey);
  return deriveHybridKey({
    suite,
    classicalSecret: context.classicalSecret,
    pqSecret: sharedSecret,
    salt: context.salt,
    transcript: concatBytes(context.transcript, sha3_256(ct)),
  });
}
