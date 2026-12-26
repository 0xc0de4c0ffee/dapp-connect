# Dependency boundary

Informative for repository implementation choices, not a protocol rule.

## Decisions

| Area | Package or module | Wrapper responsibility |
|---|---|---|
| Core | `nostr-tools`, `@noble/hashes`, `@noble/ciphers`, `@noble/post-quantum` | Keep protocol layer small and Noble-only (no Web Crypto); use established Nostr, hash, AEAD, and FIPS 203 ML-KEM primitives |
| SDK crypto and NIPs | `@noble/*`, `nostr-tools`, `qr` | Shared curve, cipher, hash, and Nostr primitives |
| Base encodings | `@scure/base`, `multiformats` | Strict base64 and canonical CID base32/base36 and varints |
| CID | `multiformats` | CIDv1, `sha2-256`, 32-byte digests, supported multibase, canonical varints |
| DAG-CBOR | `@ipld/dag-cbor` encode, `cborg` strict decode | Canonical re-encode equality, map order, no floats or invalid UTF-8, depth and size bounds, link projection |
| Manifest schema decode | `sdk/src/manifest/decode.ts` | Convert CBOR maps and links into bounded schema objects |
| EVM ABI | `viem` | ABI codec, Keccak-256, selectors, EIP-712 digest; local bounds and canonical checks |
| EVM metadata CBOR | `cborg` | Bounded map with strict UTF-8 and duplicate-key checks |
| ENS | `viem` ENS actions | Resolver routing, normalization, CCIP-Read support |

Wrappers preserve package entrypoints and error behavior. Local validation
remains for CID canonicality, DAG-CBOR ordering and numeric rules, schema values,
ABI padding and offsets, metadata bounds, and streaming readers. Pinned manifest
roots, raw wire vectors, and SDK vectors are checked by local tests.

## Review triggers

- Security advisories or major releases in `viem`, `nostr-tools`, `@noble/*`,
  `multiformats`, `@ipld/dag-cbor`, `cborg`, or `@scure/base`.
- Requirements for CAR proofs, additional IPLD codecs, or streaming decode.
- Proposals to replace maintained codecs with smaller local implementations.
- Maintained strict JSON parsing with duplicate-key, lexical integer, float, and
  lone-surrogate rejection.

Evaluated versions: `multiformats 14.0.8`, `@ipld/dag-cbor 11.0.0`,
`cborg 7.0.1`, `@scure/base 1.2.6`. `@ipld/dag-json 12.0.0` was evaluated and
is not used. Pinned versions are in `sdk/package.json` and `core/package.json`.
