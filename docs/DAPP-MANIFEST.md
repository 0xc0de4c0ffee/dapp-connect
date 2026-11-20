---
title: Decentralized Application Manifest
description: A content-addressed application manifest associates display context and optional signer attestations with one root.
author: contributors
discussions-to: https://ethereum-magicians.org/
status: Draft
type: Standards Track
category: ERC
created: 2026-11-04
requires: 155, 712, 1271, 7730
---

## Abstract

This ERC defines a content-addressed application metadata graph. A root identifies contracts, ABIs, icons, and [ERC-7730](https://eips.ethereum.org/EIPS/eip-7730) descriptors. An envelope carries optional signatures over the root CID. Discovery records a location and its principal separately from signer authentication. The manifest provides context, not authorization.

## Motivation

Application metadata supplied during signing can change between retrievals or be asserted by an unverified peer. A wallet needs a stable reference for the bytes used to display application context. ERC-7730 defines descriptor applicability to signed data but not an application-wide reference for contracts, ABIs, icons, and descriptors.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174) when, and only when, they appear in all capitals.

The encoding uses [DAG-CBOR](https://ipld.io/specs/codecs/dag-cbor/spec/), [CIDv1](https://specs.ipfs.tech/cid/), [DAG-JSON](https://ipld.io/specs/codecs/dag-json/spec/), and [JSON](https://www.rfc-editor.org/rfc/rfc8259). HTTP follows [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110); origins follow [RFC 6454](https://www.rfc-editor.org/rfc/rfc6454). Signatures use [BIP-340](https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki), [EIP-712](https://eips.ethereum.org/EIPS/eip-712), and [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271). ENS discovery uses [ENSIP-5](https://docs.ens.domains/ensip/5), [ENSIP-7](https://docs.ens.domains/ensip/7), and [ENSIP-10](https://docs.ens.domains/ensip/10); identifier verification uses [NIP-05](https://github.com/nostr-protocol/nips/blob/master/05.md). Lengths are UTF-8 bytes; integers are safe JSON integers. Loopback includes `localhost`, `.localhost`, `127.0.0.0/8`, and `::1`.

- **Manifest envelope** — a block linking one root and optionally carrying signatures.
- **Root** — a block declaring application fields and leaf links.
- **Leaf block** — content addressed by a root leaf link.
- **Discovery binding** — the selected `(mechanism, principal)` for a manifest location.
- **Authenticated signer** — a key verified against a signature over the root CID, independently of discovery.

### Content model

The envelope and root MUST be `dag-cbor` blocks addressed by CIDv1 `sha2-256`, each with integer `version` `1`. A leaf MUST contain exactly its declared content bytes and have a CIDv1 `sha2-256` address with the codec specified by its CID. The root MUST NOT embed leaf bytes. Every CID string MUST be canonical lowercase base32 CIDv1; base36, uppercase, and abbreviated strings are invalid.

| Object | Known members and shapes |
|---|---|
| `ManifestJson` | `envelope`, `root` |
| `ManifestEnvelope` | `version: 1`, `root: Link`, `signatures?: Signature[]` |
| `ManifestRoot` | `version: 1`, `name: string`, `updatedAt: integer`, `origin?: string`, `description?: string`, `methods?: string[]`, `icon?: Link`, `maintainers?: Maintainer[]`, `contracts?: Contract[]`, `links?: Links`, `llm?: Link`, `blocks?: map`, `previous?: Link` |
| `Contract` | `chainId: integer`, `address: string`, `abi: Link`, `name?: string`, `standards?: string[]`, `clearSigning?: Link` |
| `Maintainer` | `name?: string`, `url?: string`, `nostr?: string`, `nip05?: string` |
| `Links` | `website?: string`, `docs?: string`, `support?: string`, `privacy?: string`, `terms?: string` |
| `BlockInfo` | `size: integer`, `mediaType: string`, `description?: string` |
| `Signature` | `type`, `signer`, `signature`, `chainId?` |
| `Link` | `{ "/": CID }` |

`ManifestJson`, `Link`, and `Signature` MUST reject unknown members. Every other object MAY carry extensions. Extensions MUST be included in the containing block's CID and MUST NOT change known-field rules.

`name` MUST be nonempty. `updatedAt` MUST be a non-negative safe integer and is a publisher assertion, not evidence of freshness. `origin`, if present, MUST be a serialized HTTPS or loopback HTTP origin with no path, query, fragment, or credentials. It is a publisher assertion; discovery MUST NOT promote it to a discovery principal. Comparing it with a session-supplied origin is a consumer decision independent of discovery.

`methods` MUST be strictly sorted unique hints; they convey neither availability nor permission. `contracts` MUST be unique by `(chainId, lowercase(address))`; `chainId` MUST be a positive safe integer and `address` MUST be a 20-byte `0x` address. `Contract.standards` MUST be strictly sorted unique lowercase strings matching `^(erc|eip)[1-9][0-9]{0,5}$`; these are publisher claims, not measured compliance. Each maintainer MUST contain at least one of `name`, `url`, `nostr`, or `nip05`. `nostr` MUST be lowercase 64-hex. `nip05` MUST be 1..255 bytes of `local@domain`, with one `@`, a dot in the domain, and no whitespace. A maintainer `url` MUST be HTTPS or loopback HTTP without credentials. `links` values MUST be HTTPS or loopback HTTP URLs without credentials and MUST NOT be fetched during validation.

When a leaf link exists, `blocks` MUST map every referenced leaf CID to `{size, mediaType, description?}`. Multiple links MAY share a declaration. `mediaType` MUST be a bare `type/subtype` token. A CID used in multiple roles MUST meet the strictest applicable bound. An unreferenced declaration MUST NOT authorize retrieval; consumers MUST NOT fetch it. `previous` identifies a prior root and MUST NOT be fetched or traversed.

### Leaf blocks

`icon` accepts `image/png`, `image/jpeg`, `image/webp`, or `image/svg+xml`. `abi` and `clearSigning` accept `application/json`. `llm` accepts `text/plain` or `text/markdown`. Role comparisons MUST be case-insensitive; a declared type outside the role's set invalidates the root.

Before decoding or presenting a leaf, a consumer MUST check its byte length against `BlockInfo.size`, its declared and source-reported media types, its role bound, and its bytes against its CID. A failing leaf disables only its feature. An SVG icon MUST be isolated or rasterized before rendering; its markup MUST NOT be interpreted in the wallet origin.

### Signatures

`signatures`, when present, MUST contain at least one entry. Every signature MUST cover the canonical root CID string, not the envelope CID. The following rules define signature verification:

- `nostr`: BIP-340 verifies against the lowercase 64-hex `signer` over `SHA-256("ercx-manifest-v1:" || rootCid)` using UTF-8 bytes; `chainId` MUST be absent and the signature is lowercase 128-hex.
- `ethereum` EOA: EIP-712 `Manifest(string root)` uses domain name `ERC-X Manifest`, version `1`, and `chainId` when supplied. The 65-byte `r || s || v` signature MUST have low `s`, with `v` in `{0,1,27,28}`, and recover `signer` case-insensitively.
- `ethereum` contract: `chainId` MUST be positive and the chainId-bearing digest MUST validate through ERC-1271 on that chain. An entry neither recovered nor chain-validated is invalid.

One invalid signature entry MUST prevent the envelope from authenticating any signer. An unsigned envelope authenticates none. In either case its otherwise valid metadata remains displayable as unsigned.

### Discovery

Discovery MUST select at most one location in this order: explicit reference, supplied-origin well-known, parent ENS path, ENS text record, ENS contenthash. Once selected, failure MUST NOT trigger a lower-priority mechanism, including after `404`, timeout, malformed ENS data, or invalid envelope. An address or transport-key authority without an origin MUST supply an explicit reference.

An explicit reference MUST be either a canonical `dag-cbor` envelope CID or a `./` path resolved against the supplied origin to the same origin. A path MUST be nonempty after one decode and MUST NOT contain credentials, query, fragment, backslash, empty or dot segments, or remaining percent escapes. The well-known location is exactly `<origin>/.well-known/ercx-manifest`. The parent location is `https://<parent>/.well-known/eth/<label>/.../manifest.json`; labels MUST be percent-encoded and MUST NOT be empty, `.` or `..`.

ENS names for this profile end in `.eth`, `.wei`, or `.gwei`; normalized names MUST be at most 255 bytes and contain no empty label, control character, whitespace, or `/`, `\`, `?`, `#`, `@`, `:`. The ENS text key is `ercx:manifest`; its present value MUST be an envelope CID. An absent record permits ENS contenthash selection. ENS contenthash MUST identify an IPFS content root without an interior path, expressed as `ipfs://<cid>`, `/ipfs/<cid>`, or a bare CID; trailing slashes are stripped. Retrieval at `/.well-known/ercx-manifest` MUST have proof binding that path's bytes to the content root. An unproven gateway path response MUST be rejected.

### Retrieval and validation

HTTP retrieval MUST use HTTPS or loopback HTTP, return exactly `200`, and reject redirects, credentials, queries, and fragments. Requests MUST send `Accept: application/vnd.ercx.manifest+cbor, application/cbor, application/json`. Response `Content-Type` MUST be one of those values, compared case-insensitively with parameters ignored. URLs MUST reject dot segments after decoding `%2e`, `%2f`, `%5c`, and `%25`.

A CBOR response contains the envelope block and requires retrieval of the root by CID. A JSON response contains UTF-8 `ManifestJson`; the root's canonical DAG-CBOR bytes MUST hash to the envelope root link. JSON parsing MUST reject duplicate keys, floats, unsafe integers, lone surrogates, and trailing data. Retrieval yields bytes and an envelope, not an authenticated signer; metadata MUST remain unverified until signature verification.

Validation MUST proceed in this order: select location; bounded retrieval; validate envelope and root-link syntax; check root CID equality; validate fields and limits; verify signatures when claiming a signer; record discovery binding; check each leaf before use.

| Mechanism | Discovery principal |
|---|---|
| `explicit-cid` | `none` |
| `explicit-path`, `well-known` | Supplied HTTP origin |
| `parent` | Parent ENS name and subpath |
| `ens-text`, `ens-contenthash` | Resolved ENS name |

Discovery records the location and mechanism, not a verified signing key. A verified signature on an `explicit-cid` manifest MAY establish separate key attribution after verification; its discovery principal remains `none`. A discovery binding MUST NOT be treated as permission or as signer authentication. Peer-supplied name, icon, links, and origin MUST remain claims and MUST NOT be attributed to the peer or application without an independent binding. A NIP-05 identifier MUST NOT be presented as a signer binding unless a maintainer has matching `nostr` and `nip05` and lookup resolves to the signing key.

A wallet MUST NOT claim clear signing unless the descriptor leaf passes the leaf checks, either a discovery principal other than `none` or an independently verified manifest signer is bound to the application, and the call's chain ID and target address match a `contracts` entry whose ABI and `clearSigning` leaves were used. A verified signature alone does not establish that its key belongs to the application. ERC-7730 determines descriptor applicability to signed data. Otherwise the wallet SHOULD show raw calldata with an unverified-metadata warning.

### Limits and failure

Bounds MUST apply before allocation and decoding. The following limits apply:

| Category | Item | Limit |
|---|---|---|
| Bytes | Envelope; root | 64 KiB; 256 KiB |
| Bytes | ABI; descriptor; icon; `llm` | 1 MiB; 256 KiB; 256 KiB; 1 MiB |
| Bytes | Total distinct leaf content | 8 MiB |
| Bytes | Signature hex; description; block description | 4 KiB decoded (at most 8,194 characters including `0x`); 4 KiB; 512 bytes |
| Bytes | Root name; optional contract/maintainer name; method hint | 1..128; at most 128; 1..128 |
| Bytes | CID text; URL | 128; 2 KiB |
| Count | Known leaf-link occurrences plus `previous`; contracts; methods | 128; 64; 64 |
| Count | Maintainers; signatures; standards per contract | 16; 16; 16 |
| Depth | Nesting | 128 levels |
| Time | Each fetch | 10 s |

An invalid envelope, root, structural link, required field, or count or size limit MUST invalidate the manifest. An optional leaf failure MUST disable only its feature unless the total leaf budget is exhausted; exhaustion disables remaining leaf features. Manifest failure MUST NOT close an associated session, change permissions, or initiate another discovery mechanism.

## Rationale

A separate envelope permits signature changes without changing the root CID. An alternative of signing the envelope would change the signed address whenever signatures change. `blocks` provides size and type declarations before leaf retrieval; an alternative of embedding leaves in the root would make the root depend on their bytes. Fallback after a failed higher-priority discovery candidate would allow a lower-priority source to replace it. Compiler metadata identifies build artifacts rather than application display context. ENS alone does not bind referenced leaf bytes.

## Backwards Compatibility

Applications may adopt this optional metadata graph without changing provider or ERC-7730 interfaces. The well-known path follows [RFC 8615](https://www.rfc-editor.org/rfc/rfc8615); the path and media type require registration. The signature domains remain fixed for this version.

## Security Considerations

### Retrieval influence

An attacker controlling a discovery location can return hostile content or target a local service. The asset is the wallet's network access. Scheme, destination, priority, and fetch bounds limit this influence.

### Attribution

An attacker controlling a peer claim can assert another application's name or origin. The asset is the attribution shown to a user. Content integrity, discovery principal, and authenticated signer are distinct evidence; none grants contract control or permission.

### Misleading metadata

An attacker publishing a valid root can supply an ABI for a different contract or an imitative icon. The asset is the user's interpretation of a transaction. CID and signature verification do not establish truthfulness.

### Embedded content

An attacker can place active SVG or instructions in an `llm` leaf. The assets are wallet execution context and signing decisions. Such content remains untrusted application data.

### Verification cost

An attacker can supply numerous contract signatures or large blocks. The assets are computation and network capacity. Bounds apply before expensive verification or decoding.

### ENS trust

An attacker controlling an ENS resolver can substitute records or unproven gateway responses. The asset is the name-to-content association. Path inclusion proof and separate signer verification prevent a gateway response from masquerading as root-bound content.

### Failure containment

An attacker can make metadata invalid or unavailable. The asset is the associated session and its permissions. Manifest failure remains separate from session state.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
