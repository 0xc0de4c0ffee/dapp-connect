# Wire vectors

`catalog.json` indexes one JSON file per request, response, provider event, or
error. `raw` contains decrypted JSON-RPC and `signed` contains the complete
NIP-01 event. An unsigned event omits `id` and `sig`; a publish frame is
`["EVENT", signed]`. NIP-59 entries add the signed `layers.seal`; the rumor is
recovered by decrypting that seal. Ordinary examples use direct NIP-44 in kind
`24133`; `envelope-nip59-*` entries cover Connect, Accept, and capability
confirmation using ephemeral `21059` or stored `1059` with NIP-40 expiry.
Entries are independent wire specimens rather than one session transcript.
`chunk.json` contains two-part signed chunk fixtures for `24133`, `21059`, and
`1059`.

`manifest.json` contains one root and leaf set with one canonical DAG-CBOR
variant carrying exact root bytes, envelope bytes, CIDs, and signatures. `root`
is the schema projection; `leaves` contain raw `application/json` ABI and
ERC-7730-style descriptor blocks, an SVG icon, and `agents` Markdown. The SDK
`evm_manifest` access overlay is a separate RPC vector. Supported root codecs
are `dag-cbor`; supported leaf codecs are `raw` and `dag-cbor`. Name resolution
is host-owned.

Run `bun run check:raw` to verify signed event IDs and signatures, recipient
decryption, NIP-59 layers, payload equality, EVM message and typed-data
signatures, manifest signatures, CID bytes, and declared leaf sizes. The
descriptor is a format sample and does not claim ERC-7730 schema validation or
wallet policy enforcement.

All keys are fixed test-only values: `privkey(4)`, its field complement
`privkey(-4 mod n)`, and a deterministic rotation derived from `privkey(4)`.
The event clock is pinned at Unix second `1800000000`. These are format
fixtures, not live relay captures or interoperability evidence.
