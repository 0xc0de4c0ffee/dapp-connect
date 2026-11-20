# Indexed one-way chunk transfer (research)

Status: proposed transfer of one oversized application request. It is not
`connect=v1` wire. Responses stay single-event; the implemented request-only
`session_payload_*` controls are separate ([spec](../lib/ERCX-CHUNKING.md)).

## Exchange

The sender serializes one `Request` with a reserved logical `call` ID and splits
raw UTF-8 bytes into ordered parts. It first sends an authenticated index with
`call`, fresh `transfer`, `count`, `totalBytes`, full SHA-256, and per-part sizes
and hashes. The receiver validates the sender, selection, bounds, size sum, and
actual event size, then returns a readiness ACK. A relay `OK` is not that ACK.

Parts are authenticated `session_chunk_part` requests. Each is checked against
the accepted index; identical duplicates may be ACKed, conflicting parts fail.
A final `session_chunk_finish` reports missing indexes or confirms the complete
body. The receiver verifies length and full hash, decodes UTF-8, parses exactly
one `Request` with `id=call`, and applies normal admission. The handler executes
once. State is keyed by `(sender, call, transfer)` and cleared on reconnect,
close, selection removal, or timeout.

```text
start(list, total, hash) --> validate, allocate --> readiness ACK
part(i) ------------------> verify index --------> part ACK
finish -------------------> missing [] OR dispatch once
```

An ACK-lost retry uses a fresh control RPC ID with identical parameters. Do not
reset the deadline, re-execute, or change the index under one transfer ID. An
uncertain result must not trigger a new transfer. Responses are not chunked; an
oversized response fails explicitly.

## Bounds

The entire index must fit one selected event under the strictest relay frame and
content limits. If it does not fit, fail before publishing; do not silently
fragment the index. Choose part sizes from measured limits, not a universal
constant. Bound bytes, parts, concurrent transfers, pending RPCs, cache, and
deadlines on both sides.

Measured `eth_call` ciphertext content characters (Bun 1.3.11, not full frames):

| Raw | Direct `24133` | NIP-59 `21059`/`1059` |
|---:|---:|---:|
| 1 KiB | 3,504 | 5,552 |
| 4 KiB | 13,744 | 19,204 |
| 16 KiB | 54,704 | 76,548 |
| 32 KiB | 109,324 | 153,012 |

Check both NIP-11 `max_content_length` characters and `max_message_length`
frame bytes.

## Validation cases

1. Lost start ACK: identical retransmit; no second allocation.
2. Oversized index or mismatched size/hash: no dispatch.
3. Out-of-order, missing, or duplicate parts: report missing, then accept the
   complete body once.
4. Duplicate finish or lost finish ACK: no re-execution.
5. Wrong recipient/signer, reconnect, timeout, or close: reject and release
   staging and any extra subscription.

## Recipient routing

This proposal uses the existing session `p` tag. A separate
[routing experiment](ROUTING.md) considers a fresh receiver key exchanged after
readiness. A sender-known tweak of the session key is unsafe if a derived
private key leaks; no alternative inbox is part of this candidate.
