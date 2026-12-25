# IPLD module specification

Status: alpha. Normative for `sdk/src/ipld/`.

## Scope

Content-addressed block exchange (`ipld_get`) over an encrypted connection.
CIDs hash exact uncompressed block bytes. DAG-CBOR encoders produce canonical
bytes before hashing; raw blocks are opaque byte sequences. `ipld_get` exchanges
and verifies CIDv1 `sha2-256` blocks. The local path resolver decodes `dag-cbor`
only. Manifest leaves are single verified blocks; UnixFS file proofs are not
provided.

## CID

- CIDv1 only: `0x01 || varint(codec) || varint(0x12 sha2-256) || varint(len) || digest`.
- `raw` codec `0x55` is the default; `dag-cbor` codec `0x71` is used for path
  traversal. Other codec values are transported as opaque verified blocks.
- Text uses base36 (`k…`, emitted) or base32 (`b…`, accepted). Dapp manifest
  links require canonical base32.
- `multiformats` supplies CID, multihash, multibase, and varint primitives. The
  wrapper enforces CIDv1, `sha2-256`, 32-byte digests, supported bases, and
  canonical varints.

## Blocks and DAG-CBOR

- Fixed payload chunks are 64 KiB; accepted chunk sizes are 4 KiB to 1 MiB;
  payloads are at most 8 MiB; one block is at most 2 MiB. `putPayload()`
  returns independent chunk CIDs, not a root.
- `BlockStore` is an LRU keyed by canonical base36 CID text, defaulting to 512
  blocks and 128 MiB. Base32 and base36 lookups canonicalize to the same entry.
  Bytes are copied on insert and read.
- DAG-CBOR decoding uses strict `cborg` with `useMaps`, followed by canonical
  re-encoding comparison. Decoders reject non-minimal integer/tag/length
  encodings, non-text keys, duplicate or unordered keys, floats, invalid UTF-8,
  indefinite lengths, and oversize input. Encoding uses `@ipld/dag-cbor`.
- `ipfs://<cid>` and `ipfs://<cid>/<path>` support bounded DAG-CBOR traversal up
  to 64 segments and 8 KiB of path. `payload=cid` descriptors use
  `{"v":1,"cid":…,"size":…}`.

## Wire

- Request `ipld_get`: `{ cid, path? }` or `{ ref: "ipfs://<cid>/<path>" }`.
- Response `{ cid, size, data }` uses standard padded base64 terminal-block
  bytes.
- Path traversal follows DAG-CBOR links up to 64 segments/hops and 2 MiB per
  block using the local store or peer exchange.
- Receivers verify the multihash before storing and reject mismatches with
  `ipld_block_hash_mismatch`; missing blocks return `ipld_block_missing`.
- `serveBlocks(target, exchange)` registers the `ipld_get` handler.
- Private payloads are not fetched from public networks by this module.

## Limits and errors

`ipld_request_invalid`, `ipld_block_missing`, `ipld_block_hash_mismatch`,
`Payload is too large`, `Chunk size is invalid`.

## Non-goals

Possession protocols, CAR batches, per-field link graphs, and public gateway
retrieval are outside this module. Applications may fetch explicitly public
payloads under their own gateway policy.
