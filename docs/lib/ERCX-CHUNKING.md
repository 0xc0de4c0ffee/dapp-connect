# Implemented ERC-X request chunking (implementation note)

This describes the current core's optional `session_payload_part` and
`session_payload_commit` controls. They carry one uncompressed serialized
application request; responses remain
single-event. The session envelope, relay set, recipient key, and EVM method
schema remain unchanged. Ordinary requests MUST NOT fragment implicitly.

## Admission and wire

In an active session, both controls MUST be advertised by the recipient and
selected in the caller's outbound direction, as MUST the enclosed application
method. The peer checks selection again after reassembly; neither selection
nor staging authorizes application execution. Parts and commits use the
session-selected envelope, recipient `p`, relays, retention and sender key.

```typescript
interface SessionPayloadControls {
  session_payload_part(params: {
    transfer: Hex64; index: number; count: number;
    sha256: Hex64; data: string; // canonical base64url of raw bytes
  }): { accepted: true };
  session_payload_commit(params: {
    transfer: Hex64; count: number; totalBytes: number;
    sha256: Hex64; partsRoot: Hex64;
  }): { missing: number[] } | { response: Response };
}
```

`transfer` is a fresh CSPRNG 32-byte ID (lowercase `Hex64`). A part's `sha256`
is the SHA-256 of its decoded nonempty bytes. `partsRoot` is
`SHA-256(UTF8("ercx-payload-v1:parts") || Σ(uint32be(partLength_i) || SHA-256(part_i)))`
over indices in order. The commit's `sha256` is the SHA-256 of the full
uncompressed serialized request bytes; `totalBytes` is their length. The
receiver rejects unknown fields, noncanonical base64url, conflicting count or
part contents and any hash/size mismatch. Exact duplicate parts are accepted.

## Delivery and replay

1. Sender measures signed event/frame and content size against the strictest
   relay limits, partitions the serialized request into at most 256
   parts, and sends at most four correlated part requests in flight. Each
   must return `{accepted:true}`; an absent ACK or failed publish fails the
   call. No automatic retry of those failures. Part `data` is additionally
   capped at 24,000 base64url characters per part.
2. After all ACKs, sender sends the commit. The receiver returns missing
   indices if any; the sender resends only those indices with new request IDs
   and repeats the same commit, at most three commit attempts. An unknown
   transfer ID is an error, not `{missing:[...]}`.
3. Once count, lengths, ordered-part root, whole hash and decoded JSON have
   been checked, the receiver rejects an enclosed `session_*` method and
   invokes the normal application handler **once**. The commit replies
   `{response: Response}`; an application error stays inside that `Response`.

Staging is bounded to 256 parts per request, four concurrent requests, 4 MiB
aggregate bytes and 120 seconds from the first part. Completed responses are
cached for up to 120 seconds (at most 64). Consumed IDs remain blocked for
900 seconds (at most 4,096), even if a cached response is evicted. Duplicate
commits return a retained response; after eviction they error without rerunning
the handler. A full consumed-ID table rejects new commits before dispatch.
Local tests cover missing-index recovery after a late part, duplicate commits,
post-cache replay rejection, and staged-part loss on reconnect.
Close or reconnect discards staged and cached state. Signed event freshness
and `(sender, id)` request deduplication are independent replay boundaries.

`retention=0` requires the recipient to be online; stored NIP-59 kind `1059`
provides bounded catch-up, not guaranteed delivery. A relay `OK` is not a
receiver ACK. Part and commit events MUST use only the outer tags permitted
by the selected session envelope.
