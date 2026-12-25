# Dependency boundary (research decision)

Informative for this repository's implementation choices, not a wire rule for either draft.

## Question

How much SDK cryptography, encoding, CID, CBOR, JSON, ABI, and EVM code should be delegated to
maintained dependencies instead of local implementations, without weakening strict bounds and
canonical wire checks?

## Decision

| Area | Choice | Reason |
|---|---|---|
| Core (`dapp-connect`) | keep `nostr-tools` + `@noble/hashes` only | Protocol layer remains small; Nostr events and hashes come from established packages |
| SDK crypto / NIPs | `@noble/*`, `nostr-tools`, `qr` | Shared hash/cipher/curve and Nostr primitives stay aligned with the ecosystem |
| Base encodings | `@scure/base` for strict base64; `multiformats` bases/varint for CID base32/base36 | Replaces repeated `btoa`/`atob`, hand base32/base36, and local varint; wrappers retain canonical checks and reject mixed alphabets |
| CID | `multiformats/cid` + `multiformats/hashes/digest` + bases | CID mechanics are library-owned; the SDK wrapper still requires CIDv1, `sha2-256`, 32-byte digests, supported multibase, and minimal varints |
| DAG-CBOR | `@ipld/dag-cbor` encode + `cborg` decode with strict options/useMaps | Library handles tokenising/encoding; wrapper preserves exact-byte canonical re-encoding, map order, no-float/no-invalid-UTF-8, depth/size bounds, and `{ link }` projection |
| Manifest schema decode | local `manifest/decode.ts` over CBOR values | DAG-JSON/strict JSON is not a manifest wire format; CBOR maps/links convert to bounded schema objects only |
| EVM ABI codec | `viem` (`encodeAbiParameters`/`decodeAbiParameters`, `keccak256`, `toFunctionSelector`) | Removes local ABI arithmetic, hashing, selector prefixes, and hex loops; local types/bounds plus re-encode canonical checks stay |
| EVM metadata CBOR | `cborg` decode with strict map/UTF-8/duplicate options | Solidity metadata trailer is a bounded CBOR map; library replaces a second local CBOR reader |
| EIP-712 manifest digest | `viem` `hashTypedData` | Removes local domain/type/uint256/concat hashing; noble curves remain for BIP-340 and synchronous EOA recovery with explicit low-S rejection |
| ENS | existing `viem` ENS actions | No duplicate resolver/hash implementation |

Wrappers keep package entrypoints and error behavior stable. Local strict validation is retained where
libraries are permissive by design (CID canonicality/bounds, DAG-CBOR ordering/floats/UTF-8/depth,
schema value rules, ABI canonical padding/offsets/trailing bytes, metadata bounds, and bounded streaming readers that never buffer via `arrayBuffer`). Pinned manifest
roots, raw wire vectors, and SDK vectors continue to pass unchanged.

## Review triggers

- A security advisory or major release in `viem`, `nostr-tools`, `@noble/*`, `multiformats`,
  `@ipld/dag-cbor`, `cborg`, or `@scure/base`.
- A requirement for CAR proofs, additional IPLD codecs, multicodec tables, or streaming decode.
- Any proposal to remove a dependency: only if local code remains smaller, covered by vectors,
  and does not weaken canonical/bounds checks.
- Re-evaluate strict JSON parsing if a maintained parser exposes duplicate-key, lexical integer,
  floating-point, and lone-surrogate rejection hooks.

Evaluated package versions on 2026-12-25: `multiformats 14.0.8`, `@ipld/dag-cbor 11.0.0`,
`cborg 7.0.1`, `@scure/base 1.2.6` (added); `@ipld/dag-json 12.0.0` evaluated and rejected (DAG-JSON is not used).
Pinned runtime versions are in `sdk/package.json` and `core/package.json`.
