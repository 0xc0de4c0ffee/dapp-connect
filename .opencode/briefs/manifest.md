# Brief — Decentralized Application Manifest

## Problem

Ethereum wallets render a signing request using application context — name,
icon, contract ABIs, and increasingly an ERC-7730 descriptor — obtained from the
dapp at signing time or from a connection URI. That context is fetched by URL
or asserted by the peer, so it is mutable and unbound: two fetches can return
different bytes, a clone can serve near-identical metadata, and the wallet
cannot state which bytes produced the screen the user approved. ERC-7730
standardizes the descriptor and its binding to signed data but gives no
application-wide reference tying a dapp's contracts, ABIs, icons, and
descriptors to one verifiable set. A user cannot distinguish verified metadata
from metadata the peer merely claimed, nor audit what was displayed.

## Outline

| Section | Contract |
|---|---|
| Abstract | Content-addressed application-metadata graph with optional signatures; context, not authorization. |
| Motivation | Wallet-displayed metadata is mutable and peer-claimed; ERC-7730 has no application-wide reference. |
| Conventions | Cite dependencies; fix only proposal-local choices. |
| Vocabulary | Define five terms: manifest envelope, root, leaf block, discovery binding, authenticated signer. |
| Content model | Object shapes, closed vs extension objects, field rules. |
| Leaf blocks | Role/media-type table and pre-use verification; no discovery content. |
| Signatures | What is signed, three verification rows, count bound, invalid-entry rule. |
| Discovery | Inputs, fixed priority, no fallback, explicit-reference grammar, ENS locations. |
| Retrieval and encoding | HTTP profile, Accept, CBOR/JSON carriage, CID retrieval, parse rejections, no signer claim. |
| Validation and binding | Ordered validation list, binding table, clear-signing gate, NIP-05 condition. |
| Limits and failure | Bounds and failure containment. |
| Rationale | Why envelope separate, why `blocks`, why no fallback, why not compiler metadata or ENS alone. |
| Backwards compatibility | Unaffected interfaces, names needing registration, frozen signature domains. |
| Test cases | Fixture with exact CID and signature, plus rejection table. |
| Security considerations | Retrieval influence, binding vs identity, misleading-but-verifying metadata, embedded content, verification cost, ENS trust, failure containment. |

## Requirements

R1 (MUST, wire) Three block kinds: envelope, root, leaf. Envelope and root are
`dag-cbor` blocks addressed by CIDv1 `sha2-256`, and `version` is integer `1`
in both. Leaf blocks are addressed by CIDv1 `sha2-256` with the codec carried
by the CID (raw in the reference fixture) and hold exactly the declared content
bytes. Leaf bytes are never embedded in the root.

R2 (MUST, wire) Envelope has exactly `version`, `root` link, and optional
`signatures` as known members; any other envelope member is an extension under
R3 and is preserved, not rejected.

R3 (MUST, wire) `ManifestJson`, `Link`, and `Signature` are closed; every
other object, including the envelope and root, may carry extensions that are
included in CIDs and never change known-field rules.

R4 (MUST, wire) Every CID is canonical lowercase base32 CIDv1; base36,
uppercase, or abbreviated forms rejected.

R5 (MUST, wire) `name` 1..128 bytes; `description` at most 4 KiB; `updatedAt`
non-negative safe integer, a publisher assertion not a freshness signal.

R6 (MUST, wire) `origin`, when present, is a serialized origin only (scheme,
host, optional port), HTTPS or loopback HTTP, no path, query, fragment, or
credentials; a publisher assertion that discovery never promotes. Comparing a
session-supplied origin with `root.origin` is the consumer's own step;
discovery neither performs nor implies it.

R7 (MUST, wire) `methods` 0..64 strictly sorted unique 1..128-byte hints; not
availability, permission, or authorization.

R8 (MUST, wire) `contracts` 0..64, unique by `(chainId, lowercase(address))`;
positive safe-integer `chainId`; 20-byte `0x` address; `name` at most 128 bytes.

R9 (MUST, wire) `Contract.standards` 0..16 strictly sorted unique lowercase
`^(erc|eip)[1-9][0-9]{0,5}$`; publisher claim, not measured compliance.

R10 (MUST, wire) `maintainers` 0..16; each has at least one of `name`, `url`,
`nostr`, `nip05`; `nostr` is lowercase 64-hex.

R11 (MUST, wire) `blocks` maps CID to `{size, mediaType, description?}`;
required whenever a leaf link is present; every leaf link has an entry keyed by
that CID; multiple links may share a declaration.

R12 (MUST, security) An unreferenced `blocks` entry authorizes no retrieval and
is never fetched.

R13 (MUST, wire) Fixed media types per role: `icon` png/jpeg/webp/svg+xml;
`abi` and `clearSigning` `application/json`; `llm` `text/plain` or
`text/markdown`; any other type for a role invalidates the root.

R14 (MUST, security) A leaf is not decoded or presented until bytes match the
declared media type and size, satisfy the role bound, and hash to the CID;
failure disables only that leaf's feature.

R15 (MUST, security) `previous` records a prior root and is never fetched or
traversed.

R16 (MUST, wire) `signatures`, when present, has 1..16 entries; an empty array
is invalid.

R17 (MUST, decision) Every signature signs the canonical root CID string, never
the envelope CID.

R18 (MUST, decision) `nostr`: BIP-340 over `SHA-256("ercx-manifest-v1:" ||
rootCid)`; `chainId` absent.

R19 (MUST, decision) `ethereum`: EIP-712 `Manifest(string root)` under domain
name `ERC-X Manifest`, version `1`; EOA entry is a 65-byte low-`s` signature
whose recovery yields `signer`.

R20 (MUST, decision) Contract signature requires a positive `chainId` and
validates through ERC-1271 on that chain; an entry that is neither recoverable
nor chain-validated is invalid.

R21 (MUST, decision) One invalid entry prevents that envelope from
authenticating any signer; an unsigned envelope authenticates none. Metadata
remains displayable as unsigned.

R22 (MUST, decision) Discovery selects at most one location in fixed order:
explicit reference, supplied-origin well-known, parent-ENS path, ENS text
record, ENS contenthash; records the binding.

R23 (MUST, security) After selection no failure moves to a lower-priority
location, including 404, timeout, malformed ENS record, or invalid envelope.

R24 (MUST, security) Explicit reference is a canonical `dag-cbor` envelope CID
or a `./` path resolved against the supplied origin and required same-origin; no
credentials, query, fragment, backslash, dot segment, or percent escape
remaining after the single decode.

R25 (MUST, decision) Well-known is exactly `<origin>/.well-known/ercx-manifest`;
parent is `https://<parent>/.well-known/eth/<label>/.../manifest.json`, labels
percent-encoded, no empty, `.` or `..` label.

R26 (MUST, decision) ENS text record uses key `ercx:manifest` on `.eth`, `.wei`,
or `.gwei`; its value is an envelope CID; an absent record permits contenthash.

R27 (MUST, security) ENS contenthash is used only as an IPFS content root with
no path; the manifest is read at `/.well-known/ercx-manifest` and must be proven
bound to that root before use; a gateway path response without an inclusion
proof is rejected.

R28 (MUST, decision) An address or transport-key authority with no origin
requires an explicit reference.

R29 (MUST, security) HTTP retrieval is HTTPS or loopback HTTP, status exactly
200, `Accept: application/vnd.ercx.manifest+cbor, application/cbor,
application/json`, no redirects, no credentials, query, or fragment.

R30 (MUST, decision) CBOR body is the envelope block and the root is fetched by
CID; JSON body is the closed `{envelope, root}` whose root DAG-CBOR bytes equal
the envelope's root link.

R31 (MUST, wire) The JSON parser rejects duplicate keys, floats, unsafe
integers, lone surrogates, and trailing data.

R32 (MUST, security) Bounds apply before allocation and decoding: 64 KiB
envelope, 256 KiB root, 10 s per fetch, 8 MiB total distinct leaf bytes.

R33 (MUST, decision) Retrieval yields bytes and an envelope only; it
authenticates no signer and must be presented as unverified until a signature
step completes.

R34 (MUST, security) Fixed validation order: select location, bounded
retrieval, envelope and root-link syntax, root CID equality, field and limit
validation, signature verification when a signer claim is made, binding record,
leaf check before each use.

R35 (MUST, decision) A binding is `(mechanism, principal)` where principal is
an HTTP origin, a parent ENS name plus subpath, a resolved ENS name, or none;
never permission.

R36 (MUST, decision) `explicit-cid` without a verified signature yields binding
`none`; with one it yields the signing key.

R37 (MUST, security) A wallet does not claim clear signing unless the
descriptor leaf passed R14, a binding other than `none` exists, and the call's
chain ID and target address match a `contracts` entry whose ABI and
`clearSigning` leaves were the ones used. The descriptor-to-data binding
remains ERC-7730's job.

R38 (SHOULD, security) Otherwise the wallet shows raw calldata with an
unverified-metadata warning.

R39 (MUST, security) Peer-supplied name, icon, links, and origin are shown as
claims and never attributed to the peer or application without a binding.

R40 (MUST, decision) A NIP-05 identifier is a signer binding only when one
maintainer entry carries matching `nostr` and `nip05` and the lookup resolves to
the signing key.

R41 (MUST, wire) Count bounds: 128 leaf links plus `previous`, 64 contracts,
64 methods, 16 maintainers, 16 signatures, 16 standards per contract.

R42 (MUST, wire) Size bounds: ABI 1 MiB, descriptor 256 KiB, icon 256 KiB,
`llm` 1 MiB, signature hex 4 KiB, description 4 KiB, block description 512
bytes, CID text 128 bytes, URL 2 KiB, nesting 128 levels.

R43 (MUST, security) An invalid envelope, root, structural link, required
field, or count/size bound invalidates the manifest; a failed optional leaf
disables only its feature unless the total budget is exhausted.

R44 (MUST, security) Manifest failure must not close an associated session,
alter permissions, or start another discovery mechanism.

R45 (MUST, security) An SVG icon is isolated or rasterized before rendering;
the manifest never causes SVG markup to be interpreted in the wallet's origin.

R46 (MUST, wire) `links` values are HTTPS or loopback HTTP URLs without
credentials and are never fetched during validation.

## Exclusions

- ERC-7730 descriptor schema and its binding to signed data.
- Transaction authorization, approval, permissions.
- Session admission, invitation syntax, relays, encryption.
- DAG-CBOR canonicalization, multihash, CID encoding (cited).
- IPFS/IPLD transport and UnixFS path resolution.
- ENS resolution mechanics and NIP-05 lookup algorithm.
- Solidity compiler metadata and bytecode provenance.
- On-chain registry or resolver contract.
- SVG isolation mechanism (the rule is kept, the mechanism is not specified).
- Caching, refresh, revocation, "latest version" policy.
- Reputation, trust scoring, verification badges.
- Wallet UI layout and icon selection heuristics.
- ERC-165 compliance measurement and source verification.

## Settled decisions

- M1 Two-state model: retrieval yields an unverified manifest; a signer claim
  requires an explicit verification step. One invalid entry removes the signer
  claim (R21) but the metadata remains displayable as unsigned. The SDK's
  separate verification call is therefore conformant; the composed
  `loadManifestPresentation` path is recorded as a gap.
- M2 Keep the inclusion-proof requirement (R27). Without a trustless resolver,
  contenthash discovery is unavailable and, per R23, does not fall back. The
  SDK gap stays recorded.
- M3 `root.origin` is a publisher assertion; discovery never promotes it. A
  consumer comparing a session-supplied origin with `root.origin` performs that
  check itself; `fetchManifest` keeps discovery binding and root origin
  independent. Recorded as a host obligation, not retrieval behaviour.
- M4 NIP-05 is a negative binding rule (R40); an implementation that never
  resolves must not present the identifier as a signer binding.
- M5 The envelope is extensible (R2/R3): `parseManifestEnvelope` preserves
  unknown members and encodes them into the envelope CID, and signatures cover
  the root CID, so extensions cannot invalidate them. Only `ManifestJson`,
  `Link`, and `Signature` are closed.
- M6 R12 is a consumer fetch policy, not a loader API rule: `ManifestBlockLoader`
  loads any declared CID on request, and callers must request only CIDs a known
  leaf link references.
- M7 Only envelope and root are `dag-cbor`; leaves are raw content addressed by
  CIDv1 `sha2-256` with the codec carried by the CID. The fixture's
  `bafkrei…` ABI leaf is raw. R41/R42 counts and sizes live only in the Limits
  section; field-table rows carry type and meaning, not repeated bounds.
