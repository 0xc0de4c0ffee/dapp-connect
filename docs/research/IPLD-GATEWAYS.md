# Manifest content and gateway proofs

Informative for the [manifest draft](../DAPP-MANIFEST.md), not additional v1
requirements. The envelope and root are canonical DAG-CBOR; a root uses CIDv1
`dag-cbor` (`0x71`). Leaf codecs are `raw` (`0x55`, including plain schema JSON)
or `dag-cbor` (`0x71`); `dag-json`, plain `json`, `dag-pb` (`0x70`), and UnixFS
are excluded from v1. A CID hashes exact bytes; `mediaType` chooses
interpretation. A filename extension, `?filename=` hint, or gateway
`Content-Type` selects neither interpretation nor block codec. DAG-CBOR CID
links use CBOR tag `42` and project to `{ "/": "<cid>" }` in schema objects, not
a gateway `link` query.

## Retrieval evidence

| Target | Sufficient evidence | Insufficient evidence |
|---|---|---|
| Direct envelope/root/leaf CID | CID-verified exact raw block bytes (`?format=raw` or equivalent) | gateway-transcoded JSON/CBOR or a matching filename/HTTP media type |
| Host ENS lookup | host resolves names separately from manifest discovery | assuming a name owns the manifest without a local trust binding |

A leaf is one block. A `Link` is a CID, never a path, and this draft defines no
recursive leaf retrieval. An `agents` leaf is a raw Markdown block, not a
directory or executable instruction. ABI/clear-signing media types are schema
JSON or DAG-CBOR, and a structured leaf codec must declare its matching media
type; `raw` leaves are opaque bytes, but role-specific media-type allowlists
still apply. A gateway may return `406` for unsupported format conversion.

## SDK gap and deferred extensions

The SDK fetches direct CIDs and rejects paths; it accepts CID-linked DAG-CBOR
roots only, rejects inline JSON wrappers and legacy root identity fields while
preserving bounded unknown extensions, and discovers only explicit CID or
relative-path references (relative paths require an origin). Name resolution
stays host-owned. Linked leaf CIDs must declare a codec-matching media type;
`dag-pb`/UnixFS leaves fail closed before resolution. Opaque `ipld_get` blocks
can have other codecs; local path resolution cannot. Contenthash/subpath
proofs are not part of this scope. A future `Resource { link, path }` would
need its own versioned schema and verified traversal; it is not a draft
`Link` form.

Sources: [CID](https://specs.ipfs.tech/cid/),
[DAG-CBOR](https://ipld.io/specs/codecs/dag-cbor/spec/),
[Path Gateway](https://specs.ipfs.tech/http-gateways/path-gateway/),
[Trustless Gateway](https://specs.ipfs.tech/http-gateways/trustless-gateway/).
