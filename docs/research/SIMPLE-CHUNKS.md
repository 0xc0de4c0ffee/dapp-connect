# One-way chunk delivery research

Status: informative. The required `session_chunk` and `session_chunk_ready`
transfer is specified in [Dapp Connect](../DAPP-CONNECT.md#chunked-requests-and-responses).
The sender pre-signs encrypted chunks, sends one header, waits for readiness,
and then publishes. A selected response exceeding one event is chunked
automatically. This note records alternatives to the readiness round trip.

## Current boundary

The header is an ordered list of verified outer event IDs with `totalBytes`,
`sha256`, and `timeoutMs`. The receiver stages only listed expected IDs. Stored
NIP-59 sessions perform one bounded `ids` lookup at the deadline; ephemeral and
direct sessions wait for live delivery. Readiness means the receiver is
watching, not that chunks arrived or an application call succeeded. Relay `OK`
or `EOSE` does not acknowledge staging.

## Open questions

- One-way delivery could publish chunks and header without readiness at the
  risk of loss when the peer is not subscribed. A declared index may reduce
  retry cost.
- Cancellation, expiry, and keying by `(sender, call)` would change the
  transfer contract.
- Tests should cover late chunks, duplicate chunks, missing chunks at deadline,
  retained storage, and a wrong bound peer before a new wire version.
