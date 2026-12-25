# Manifest content and gateway proofs

Informative for the [manifest specification](../DAPP-MANIFEST.md). The envelope
and root are canonical DAG-CBOR with CIDv1 `dag-cbor` (`0x71`). Leaf codecs are
`raw` (`0x55`) and `dag-cbor` (`0x71`). A CID hashes exact bytes; `mediaType`
selects interpretation. Filenames, query hints, and gateway headers do not
select codec or interpretation. DAG-CBOR links use CBOR tag 42 and project to
`{ "/": "<cid>" }` in schema objects.

## Retrieval evidence

| Target | Sufficient evidence | Insufficient evidence |
|---|---|---|
| Envelope, root, or leaf CID | Exact block bytes verified against the CID (`?format=raw` or equivalent) | Transcoded JSON/CBOR or a matching HTTP media type |
| Host ENS lookup | Local resolution policy bound separately from manifest discovery | Assuming a name owns a manifest without a local binding |

A leaf is one block. Links carry CIDs, not paths. Recursive leaf retrieval is
outside version 1. `agents` is raw Markdown, not a directory or executable
instruction. ABI and clear-signing media types are schema JSON or DAG-CBOR;
structured leaf codecs require matching media types. `raw` leaves are opaque
bytes subject to role-specific media-type allowlists. Gateways may return `406`
for unsupported format conversion.

## SDK behavior and deferred work

The SDK accepts direct CIDs only, decodes canonical DAG-CBOR roots, rejects
inline JSON wrappers, preserves bounded unknown extensions, and discovers
explicit CID or relative-path references. Relative paths require an origin.
Name resolution is host-owned. Linked leaf CIDs must declare a codec-compatible
media type; unsupported `dag-pb`/UnixFS leaves fail before resolution.
`ipld_get` supports opaque blocks; local path resolution supports `dag-cbor`.
Contenthash and subpath proofs are outside this scope. A future
`Resource { link, path }` would require a versioned schema and verified
traversal.

Sources: CID, DAG-CBOR, Path Gateway, and Trustless Gateway specifications.
