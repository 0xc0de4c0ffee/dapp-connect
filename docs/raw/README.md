# Wire vectors

`catalog.json` indexes one JSON file per request, response, provider event, or
error. `raw` is decrypted JSON-RPC and `signed` is the complete NIP-01 event.
An unsigned event is `signed` without `id`/`sig`; a publish frame is
`["EVENT", signed]`. NIP-59 files add the signed `layers.seal`; the rumor is
recovered by decrypting that seal. Ordinary examples use direct NIP-44 in kind
`24133`; both `envelope-nip59-*` groups show Connect, Accept, and capabilities
confirmation over ephemeral `21059` or stored `1059` (NIP-40 expiration).
These are independent wire specimens, not one session transcript. The
`session_chunk`/`session_chunk_ready` transfer is specified in the
[ERC-X module contract](../lib/ERCX.md); `chunk.json` carries two-part
signed chunk fixtures for direct `24133`, ephemeral `21059`, and stored `1059`.

`manifest.json` contains one root and leaf set with one canonical `dag-cbor`
variant carrying exact root bytes, envelope bytes, CIDs, and signatures. `root`
is the schema projection; `leaves` contain raw `application/json` ABI and
ERC-7730-style descriptor blocks, an SVG icon, and untrusted `agents` Markdown.
Shared fields are stored once.
The SDK's `evm_manifest` access overlay is a separate RPC vector, not this
application manifest. Plain `json` roots and `dag-pb`/UnixFS leaves are out of
scope; legacy manifest shapes are rejected and name resolution stays host-owned.

Run `bun run check:raw` to verify signed event IDs/signatures, recipient
decryption, NIP-59 layers, payload equality, EVM message/typed-data signatures,
manifest signer signatures, exact CID bytes (also checked with Node crypto),
and declared leaf sizes. The descriptor is a format sample, not a claim that
ERC-7730 schema checks or wallet policy have been performed. The
generation command `bun docs/raw/vectors.ts write` intentionally replaces
these test vectors; use it only when revising the specimen set.

All keys are fixed test-only values: `privkey(4)`, its field complement
`privkey(-4 mod n)`, and a deterministic rotation derived from `privkey(4)`.
The event clock is pinned at Unix second `1800000000`.
Freshness checks use that pinned clock; these are not live relay fixtures,
private credentials, user approvals, ENS ownership proofs, or
independent-peer conformance evidence.
