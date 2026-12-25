# One-way chunk delivery (deferred research)

Not `connect=v1` wire. The required `session_chunk`/`session_chunk_ready`
transfer is specified in the
[ERC-X module contract](../lib/ERCX.md): the sender pre-signs encrypted chunks,
sends one header, waits for a matching readiness reply, then publishes; a
selected response that cannot fit one event may be chunked automatically. This
note records alternatives to that readiness round trip; it does not describe
current wire behavior.

## Current boundary

The header is an ordered list of verified outer event IDs with `totalBytes`,
`sha256`, and `timeoutMs`. The receiver stages only the listed expected IDs.
Stored NIP-59 sessions make one bounded `ids` lookup at the descriptor deadline;
ephemeral/direct sessions wait for live delivery and then fail. No per-chunk ACK
is defined: readiness means the receiver is watching, not that any chunk
arrived, that the application call succeeded, or that a relay stored the event.
Relay `OK`/`EOSE` does not acknowledge receiver staging.

## Open design questions

- One-way indexed delivery would publish chunks and the header without waiting
  for readiness, accepting that a peer which never subscribes loses the
  transfer. Would a declared index reduce retry cost enough to justify the
  extra metadata?
- Cancellation, expiry, and keying by `(sender, call)` rather than the header
  alone would each change the transfer contract. Do not describe them as
  implemented.
- Test late chunks, duplicate chunk events, a missing chunk at the deadline,
  stored retention, and a wrong bound peer before proposing a new wire version.
