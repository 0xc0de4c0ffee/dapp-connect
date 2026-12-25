# IPLD specification (`sdk/src/ipld`)

Status: alpha. Normative.

## 1. Scope

Content-addressed block exchange (`ipld_get`) over the encrypted connection,
instead of libp2p. CIDs hash the exact uncompressed block bytes; the DAG-CBOR
encoder produces canonical bytes before hashing, while raw blocks need not
have a canonical representation. Any future storage or application
compression stays below the CID layer. `ipld_get`
exchanges and verifies CIDv1 `sha2-256` blocks with any codec as opaque bytes.
Only the local path resolver decodes/traverses `dag-cbor`; neither `ipld_get`
nor that resolver supplies UnixFS file proof.
Manifest leaves are single CID-verified blocks; `sdk/src/manifest` does not
traverse `dag-pb`/UnixFS.
Manifest decoding lives in `sdk/src/manifest` (DAG-CBOR only); this module still
traverses `dag-cbor` only. CID mechanics use `multiformats`, DAG-CBOR uses
`@ipld/dag-cbor`/`cborg` behind strict local wrappers, and manifest schema
conversion is local; see [dependencies](../research/DEPENDENCIES.md).

## 2. CID

- CIDv1 only: `0x01 || varint(codec) || varint(0x12 sha2-256) || varint(len) || digest`.
- Codec constants: `raw 0x55` (default writer) and `dag-cbor 0x71` (path
  decoder); other codec values can be transported as opaque CID-verified
  blocks. Text: base36 (`k…`, emitted) or base32 (`b…`, accepted) via
  `multiformats` bases. Dapp manifest links require canonical lowercase base32,
  so convert a base36 CID before using it there.
- The local wrapper still requires minimal LEB128 varints, CIDv1, `sha2-256`,
  and 32-byte digests; `multiformats` supplies the multibase/CID primitives.

## 3. Blocks

- Fixed 64 KiB chunks for payloads; chunk size 4 KiB–1 MiB; payload ≤8 MiB;
  a single block ≤2 MiB. `putPayload()` is deprecated as a payload API: it
  returns independent chunk CIDs, not a root; multi-block manifests and
  reassembly are application-owned.
- `BlockStore`: LRU keyed by canonical base36 CID text, default 512 blocks /
  128 MiB. Lookups accept base32 or base36 text and canonicalize before access,
  so the same block resolves under either form. It copies bytes on insert and
  read so callers cannot mutate a CID-keyed block.
- DAG-CBOR decoding uses `cborg` in strict mode then verifies exact canonical
  re-encoding, rejecting non-minimal integer/tag/length encodings, non-text map
  keys, duplicate or non-deterministically ordered map keys, floats, invalid
  UTF-8, and indefinite lengths. Map keys use byte-length-first, then bytewise
  order. Encoding uses `@ipld/dag-cbor` after converting manifest links to CIDs.
- `ipfs://<cid>` references; `ipfs://<cid>/<path>` supports bounded DAG-CBOR
  traversal (≤64 segments/hops, ≤8 KiB path). `payload=cid` descriptor:
  `{"v":1,"cid":…,"size":…}`.

## 4. Wire

- Request `ipld_get`: `{ cid, path? }` or `{ ref: "ipfs://<cid>/<path>" }`;
  response `{ cid, size, data }` with canonical padded base64 terminal-block
  bytes (standard RFC 4648 alphabet). Path traversal
  follows dag-cbor links (≤64 segments/hops, ≤2 MiB per block) using the local
  store or the peer exchange, never a public gateway.
- Receivers MUST verify the multihash before storing and MUST NOT use mismatched
  bytes (`ipld_block_hash_mismatch`); missing blocks are `ipld_block_missing`.
- `serveBlocks(target, exchange)` registers the server on either peer.
- Private payloads MUST NOT be fetched from public networks by this lib.

## 5. Limits & errors

- `ipld_request_invalid`, `ipld_block_missing`, `ipld_block_hash_mismatch`,
  `Payload is too large`, `Chunk size is invalid`.

## 6. Non-goals

Possession/ack protocols, CAR batches, per-field link graphs, and public-gateway
fallback are not part of the minimal encrypted block exchange. Applications may
fetch explicitly public payloads under their own gateway policy.

## 7. References

- Multiformats CID/multihash; IPFS trustless gateway.
