---
title: Decentralized Application Manifest
description: Content-addressed application metadata for wallets and other consumers.
author: contributors
discussions-to: https://ethereum-magicians.org/
status: Draft
type: Standards Track
category: ERC
created: 2026-11-04
requires: 155, 712, 1271, 7730
---

## Abstract

This ERC defines a content-addressed application manifest linking contract
ABIs, clear-signing descriptors, icons, and other display context. An
envelope carries optional signatures over the root CID without changing the
root. Consumers can verify the retrieved bytes independently of their
source; a signature alone grants no authority.

## Motivation

[ERC-7730](https://eips.ethereum.org/EIPS/eip-7730) defines how a wallet
interprets a clear-signing descriptor; it does not identify an application's
set of contracts and related resources. Fetching those resources separately
can mix versions. This ERC binds their references to one root CID and lets
independent signers attest to that root.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are
interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119)
and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

Lengths are UTF-8 bytes; integers are safe integers (`|n| <= 2^53 - 1`). `Address` is a
20-byte `0x` address. A CID is CIDv1 `sha2-256` in canonical lowercase
base32. A *link* is `{ "/": CID }`, the schema projection of a DAG-CBOR
tag-42 link. A CID identifies bytes under its own codec.

### Envelope

The envelope and root are canonical DAG-CBOR. Plain `json`, `dag-json`, and
other codecs are invalid; there is no alternate root encoding.

```typescript
type CID = string;
type Link = { '/': CID };

interface Envelope {
  version: 1;
  root: Link;
  signatures?: Signature[];
}

type Signer = `eip155:${number}:0x${string}` | `nostr:1237:${string}`;

interface Signature {
  signer: Signer;
  signature: string;
}
```

`Link` and `Signature` MUST reject unknown members. The envelope and root MAY
carry extensions; an extension joins the containing block's CID and MUST NOT
change known-field rules.

### Root

```typescript
interface BlockInfo {
  size: number;               // logical content bytes
  mediaType: string;          // bare type/subtype
  name?: string;              // single path segment, display only
  description?: string;       // <= 512 bytes
}

interface Root {
  version: 1;
  name: string;               // 1..128 bytes
  updatedAt: number;          // non-negative safe integer
  id?: string;                // opaque application identifier
  maintainers?: string[];     // opaque identifiers, <= 16
  description?: string;       // <= 4 KiB
  methods?: string[];         // sorted, unique, <= 64
  icon?: Link;
  contracts?: Contract[];     // <= 64
  agents?: Link;
  blocks?: Record<CID, BlockInfo>;
  previous?: Link;
}

interface Contract {
  chainId: number;            // positive safe integer
  address: Address;
  abi: Link;
  name?: string;              // <= 128 bytes
  standards?: number[];       // sorted unique ERC numbers, <= 16
  clearSigning?: Link;        // ERC-7730 descriptor
}
```

A root MUST use string map keys and safe integers, and MUST reject duplicate
keys, floats, lone surrogates, and trailing data. `id` and maintainer entries
are opaque 1..255-byte display claims; this ERC neither parses nor resolves them.

Contracts MUST be unique by `(chainId, lowercase(address))`; `standards`
holds strictly increasing positive ERC numbers. Root metadata is
publisher-claimed, not authorization.

`blocks` MUST declare every linked content block and MUST NOT declare any
unreferenced CID; a CID used by several roles MUST have a media type allowed by
each of them and satisfy the strictest bound. `previous` names a prior root, is
not a content declaration, and MUST NOT appear in `blocks` or be fetched or
traversed. Unknown envelope/root extensions are bounded by the containing block
limits, DAG-CBOR safe-integer/unique-key/nesting rules, and MUST NOT change
known-field validation.

### Leaves

A *leaf* is a linked content block. Only `blocks[cid].mediaType` selects
interpretation; filenames and source headers do not.

| Role | Allowed `mediaType` |
|---|---|
| `icon` | `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml` |
| `abi`, `clearSigning` | `application/json`, `application/vnd.ipld.dag-cbor` |
| `agents` | `text/markdown` |

Types compare case-insensitively. A leaf MUST match its CID, declared
`size`, and any resolver-supplied payload type MUST match its declared
`mediaType`; a gateway-decoded body is not a verified block.

Leaves are single IPLD blocks. A `dag-cbor` leaf MUST declare
`application/vnd.ipld.dag-cbor`; a `raw` leaf is opaque bytes and its `mediaType`
MUST belong to the role allowlist (for example `application/json` for
ABI/descriptor schema JSON, `image/*` for icons, `text/markdown` for agents).
Plain `json`, `dag-json`, `dag-pb`, and UnixFS leaves are invalid; this ERC
defines no recursive leaf retrieval.

`BlockInfo.name` is an optional single path segment
(`[A-Za-z0-9._-]{1,128}`, not `.` or `..`) for display and `?filename=` hints.
When present for `agents`, it MUST be `llms.txt` or `AGENTS.md`; publishers
SHOULD prefer `llms.txt`.

`agents` MUST link to raw Markdown. Consumers MUST NOT follow its
instructions or treat its URLs as manifest links; it grants no permission.

### Signatures

Every signature covers the canonical root CID string, not the envelope CID.
`signer` is `eip155:<chainId>:<address>` or `nostr:1237:<hex64>`.
`chainId` is a positive safe integer in decimal without leading zeros;
`address` is `0x` followed by 40 hexadecimal digits; `hex64` is 64
lowercase hexadecimal digits. No other namespace is valid.

- `eip155` signs `Manifest(string root)` under
  [EIP-712](https://eips.ethereum.org/EIPS/eip-712) with
  domain type `EIP712Domain(string name,string version,uint256 chainId)`,
  `name = "ERC-X Manifest"`, `version = "1"`, and `chainId` from `signer`.
  The `root` value is the canonical root CID string. The signature is
  `0x`-prefixed hexadecimal bytes. A 65-byte `r || s || v` EOA signature
  MUST have low `s`, `v` in `{0,1,27,28}`, and recover the signer address.
  A contract signature validates through
  [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) on the signer's chain
  using the same EIP-712 digest.
- `nostr:1237` is a BIP-340 signature by `signer` over
  `SHA-256(UTF-8("ercx-manifest-v1:" || rootCid))`, where `rootCid` is
  canonical. Its signature MUST be 128 lowercase hexadecimal digits.

One invalid entry prevents the envelope from authenticating any signer; an
unsigned envelope authenticates none. Otherwise valid metadata remains
displayable as unsigned.

### Retrieval

A manifest is addressed by its envelope CID. Name-to-CID resolution is
application policy, not part of this ERC.

The exact envelope, root, and leaf block bytes MUST verify against their
CIDs before use; decoded gateway representations do not suffice. Links
carry only CIDs; identity CIDs are invalid. No signer may be attributed
before root verification. Neither CID nor signature proves application or
contract ownership or grants wallet permission. A wallet MUST NOT claim
clear signing without a verified descriptor; otherwise it SHOULD warn
and display raw calldata.

### Limits

Bounds apply before allocation and decoding.

| Item | Maximum |
|---|---|
| Envelope block | 64 KiB |
| Root block | 256 KiB |
| ABI leaf | 1 MiB |
| Descriptor or icon leaf | 256 KiB |
| `agents` leaf | 1 MiB |
| Total retrieved leaf block bytes | 8 MiB |
| `signature` | 4 KiB decoded |
| Root `description`; `BlockInfo.description` | 4 KiB; 512 bytes |
| Root or contract `name`; `id`; each maintainer | 128; 255; 255 bytes |
| CID text | 128 bytes |
| Leaf links including `previous`; `contracts`; `methods` | 128; 64; 64 |
| `signatures`; `maintainers`; `standards` per contract | 16; 16; 16 |
| Nesting depth | 128 levels |

A structural, required-field, count, or size violation invalidates the manifest.
An optional leaf failure disables only that feature.

## Rationale

The separate envelope permits multiple attestations over one root CID.

## Backwards Compatibility

This format defines no compatibility fallback for earlier inline wrappers or
unsupported codecs.

## Test Cases

**M1 — canonical DAG-CBOR root.** The object
`{"version":1,"name":"Example","updatedAt":0}` encoded as canonical DAG-CBOR
has CID `bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrditxatxk6hki`.

**M2 — signature coverage.** For the M1 CID,
`SHA-256("ercx-manifest-v1:" || cid)` is
`7ecf4ab6ce2e14c3a0116a3b21cee401b39cd69c1faaf9d3965cd9779d640d57`.
A signature over the root bytes or another root CID does not verify.

An `icon` declared as `application/json`, any `dag-json` root, and any
`dag-pb` leaf are invalid even when the CID verifies. See
[raw vectors](raw/README.md).

## Security Considerations

Sources may return oversized or mismatched blocks; enforce size bounds
before decoding and CID checks before use. A signature identifies a key,
not ownership of a name or contract. Icons and `agents` text are untrusted
presentation data.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
