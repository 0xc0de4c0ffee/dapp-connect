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
ABIs, clear-signing descriptors, icons, and display context. An envelope carries
optional attestations over a root CID. Consumers verify retrieved bytes
independently of the source. Signatures identify signers and do not establish
ownership or wallet permission.

## Motivation

[ERC-7730](https://eips.ethereum.org/EIPS/eip-7730) defines clear-signing
descriptor interpretation but not an application's contract set or related
resources. Fetching those resources independently can mix versions. This ERC
binds references to one root CID and lets independent signers attest to that
root.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are
interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119)
and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

Lengths are UTF-8 bytes; integers are safe integers (`|n| <= 2^53 - 1`). An
`Address` is a 20-byte `0x` address. A CID is CIDv1 `sha2-256` in canonical
lowercase base32. A *link* is `{ "/": CID }`, the schema projection of a
DAG-CBOR tag-42 link.

### Envelope

The envelope and root are canonical DAG-CBOR. Other codecs are unsupported.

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

`Link` and `Signature` are closed. The envelope and root MAY carry extensions;
an extension joins its containing block CID and MUST NOT alter known-field
validation.

### Root

```typescript
interface BlockInfo {
  size: number;
  mediaType: string;
  name?: string;
  description?: string;
}

interface Root {
  version: 1;
  name: string;
  updatedAt: number;
  id?: string;
  maintainers?: string[];
  description?: string;
  methods?: string[];
  icon?: Link;
  contracts?: Contract[];
  agents?: Link;
  blocks?: Record<CID, BlockInfo>;
  previous?: Link;
}

interface Contract {
  chainId: number;
  address: Address;
  abi: Link;
  name?: string;
  standards?: number[];
  clearSigning?: Link;
}
```

A root uses string map keys and safe integers and rejects duplicate keys, floats,
lone surrogates, and trailing data. `id` and maintainer values are opaque
1..255-byte display strings. Contracts are unique by
`(chainId, lowercase(address))`. `standards` contains strictly increasing
positive ERC numbers. Metadata is publisher context, not authorization.

`blocks` declares every linked content block and no unreferenced CID. When a CID
serves multiple roles, its media type MUST be allowed by each role and its size
MUST satisfy the strictest limit. `previous` names an earlier root, is not a
content block, and MUST NOT appear in `blocks` or be fetched. Unknown extensions
are bounded by block limits, DAG-CBOR rules, and known-field validation.

### Leaves

A leaf is a single linked content block. Interpretation uses
`blocks[cid].mediaType`; filenames and source headers do not select it.

| Role | Allowed `mediaType` |
|---|---|
| `icon` | `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml` |
| `abi`, `clearSigning` | `application/json`, `application/vnd.ipld.dag-cbor` |
| `agents` | `text/markdown` |

Media types compare case-insensitively. A leaf MUST match its CID, declared
size, and any resolver-reported payload type. A gateway-decoded body is not a
verified block.

A `dag-cbor` leaf MUST declare `application/vnd.ipld.dag-cbor`. A `raw` leaf is
opaque bytes whose media type MUST belong to the role allowlist. Other codecs,
including `dag-pb` and UnixFS, and recursive leaf retrieval are unsupported.

`BlockInfo.name` is an optional single path segment matching
`[A-Za-z0-9._-]{1,128}`, excluding `.` and `..`. When present for `agents`, it
MUST be `llms.txt` or `AGENTS.md`; publishers SHOULD prefer `llms.txt`.

`agents` links raw Markdown. Consumers MUST NOT follow its instructions, treat
its URLs as manifest links, or derive permission from it.

### Signatures

A signature covers the canonical root CID string, not the envelope CID.
`signer` is `eip155:<chainId>:<address>` or `nostr:1237:<hex64>`, where
`chainId` is a positive decimal integer without leading zeros, `address` has 40
hexadecimal digits, and `hex64` is 64 lowercase hexadecimal digits.

- `eip155` signs `Manifest(string root)` under EIP-712 with domain
  `EIP712Domain(string name,string version,uint256 chainId)`,
  `name = "ERC-X Manifest"`, `version = "1"`, and the signer chain ID. The
  `root` value is the canonical root CID. A 65-byte `r || s || v` EOA signature
  MUST use low `s`, `v` in `{0,1,27,28}`, and recover the signer address.
  Contract signers validate through [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271)
  on the signer chain using the same digest.
- `nostr:1237` is a BIP-340 signature by `signer` over
  `SHA-256(UTF-8("ercx-manifest-v1:" || rootCid))`. The signature is 128
  lowercase hexadecimal digits.

One invalid signature prevents the envelope from authenticating any signer. An
unsigned envelope authenticates none. Otherwise valid metadata remains
displayable as unsigned.

### Retrieval

A manifest is addressed by its envelope CID. Name-to-CID resolution is
application policy. Envelope, root, and leaf bytes MUST verify against their CIDs
before use; decoded gateway representations are insufficient. Links carry CIDs
only; identity CIDs are invalid. Signers MUST NOT be attributed before root
verification. CIDs and signatures do not prove application or contract ownership
or grant wallet permission. A wallet MUST NOT claim clear signing without a
verified descriptor; otherwise it SHOULD warn and display raw calldata.

### Limits

Bounds apply before allocation and decoding.

| Item | Maximum |
|---|---|
| Envelope block | 64 KiB |
| Root block | 256 KiB |
| ABI leaf | 1 MiB |
| Descriptor or icon leaf | 256 KiB |
| `agents` leaf | 1 MiB |
| Total retrieved leaf bytes | 8 MiB |
| `signature` | 4 KiB decoded |
| Root `description`; `BlockInfo.description` | 4 KiB; 512 bytes |
| Root or contract `name`; `id`; maintainer | 128; 255; 255 bytes |
| CID text | 128 bytes |
| Leaf links including `previous`; `contracts`; `methods` | 128; 64; 64 |
| `signatures`; `maintainers`; `standards` per contract | 16; 16; 16 |
| Nesting depth | 128 levels |

Structural, required-field, count, or size violations invalidate the manifest.
An optional leaf failure disables only that leaf's feature.

## Rationale

Separating the envelope from the root allows multiple attestations over one root
CID without changing the content address.

## Backwards Compatibility

Earlier inline wrappers and unsupported codecs are not accepted as `v1`
manifests.

## Test Cases

**M1 — canonical DAG-CBOR root.** The object
`{"version":1,"name":"Example","updatedAt":0}` encoded as canonical DAG-CBOR has
CID `bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrdritxatxk6hki`.

**M2 — signature coverage.** For the M1 CID,
`SHA-256("ercx-manifest-v1:" || cid)` is
`7ecf4ab6ce2e14c3a0116a3b21cee401b39cd69c1faaf9d3965cd9779d640d57`.
Signatures over root bytes or another CID do not verify. Invalid role media
types and unsupported leaf codecs fail even when the CID verifies. See
[raw vectors](../tests/fixtures/raw/README.md).

## Security Considerations

Sources may return oversized or mismatched blocks. Enforce bounds before
decoding and verify CIDs before use. A signature identifies a key, not ownership
of a name or contract. Icons, descriptors, ABIs, and `agents` text are untrusted
presentation or execution context.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
