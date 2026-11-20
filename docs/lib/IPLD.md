# IPLD specification (`sdk/src/ipld`)

Status: alpha. Normative.

## 1. Scope

Content-addressed block exchange (`ipld_get`) over the encrypted connection,
instead of libp2p. CIDs name canonical **uncompressed** bytes; any future
storage or application compression stays below the CID layer.

## 2. CID

- CIDv1 only: `0x01 || varint(codec) || varint(0x12 sha2-256) || varint(len) || digest`.
- Codecs: `raw 0x55`, `dag-cbor 0x71`. Text: base36 (`k…`, emitted) or base32
  (`b…`, accepted). RFC 4648 base32; base36 big-endian. Dapp manifest links
  require canonical lowercase base32, so convert a base36 CID before using it
  there.
- Varints are minimal LEB128; digests are 32 bytes.

## 3. Blocks

- Fixed 64 KiB chunks for payloads; chunk size 4 KiB–1 MiB; payload ≤8 MiB;
  a single block ≤2 MiB. `putPayload()` is deprecated as a payload API: it
  returns independent chunk CIDs, not a root; multi-block manifests and
  reassembly are application-owned.
- `BlockStore`: LRU keyed by CID text, default 512 blocks / 128 MiB. It copies
  bytes on insert and read so callers cannot mutate a CID-keyed block.
- DAG-CBOR decoding rejects non-minimal integer/tag/length encodings, non-text
  map keys, duplicate or non-deterministically ordered map keys, floats, and
  indefinite lengths. Map keys use encoded-length-first, then bytewise order.
- `ipfs://<cid>` references; `ipfs://<cid>/<path>` supports bounded DAG-CBOR
  traversal (≤64 segments/hops, ≤8 KiB path). `payload=cid` descriptor:
  `{"v":1,"cid":…,"size":…}`.

## 4. Wire

- Request `ipld_get`: `{ cid, path? }` or `{ ref: "ipfs://<cid>/<path>" }`;
  response `{ cid, size, data }` with base64 terminal-block bytes. Path traversal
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
