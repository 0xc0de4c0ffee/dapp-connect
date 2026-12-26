# Dapp Connect core (ERC-X)

Status: alpha. Normative for `core/src/`. The wire specification is
[Dapp Connect](../DAPP-CONNECT.md); this document describes the module layout,
implementation choices, and local limits.

## Scope

`dapp-connect/ercx` exports `Transport` and `Session` plus URI, relay, envelope,
and error helpers. `dapp` and `whisper` profiles use the invitation-selected
envelope and `session_capabilities` confirmation. Standard NIP-46, WalletConnect,
and NIP-47 remain in their separate modules.

## Module layout

| Module | Surface |
|---|---|
| `wire/types.ts`, `wire/validation.ts` | Wire types, limits, request/response/control validation, chain normalization, reserved method checks |
| `wire/uri*.ts` | Connector URI parsing/creation, authority/origin/relay validation, manifest reference validation, query parsing |
| `wire/envelope.ts`, `wire/limits.ts`, `wire/base64url.ts`, `wire/secret.ts`, `wire/pq.ts`, `wire/chunk-frame.ts` | Envelope build/open, NIP-11 limit merge, base64url, invitation secrets, Noble PQ KEM/AEAD/handshake helpers, binary chunk framing |
| `transport/channel.ts`, `connection.ts`, `outbound.ts`, `relay-policy.ts`, `receive.ts` | Channel contract, transport facade, event sizing/signing/publish, NIP-11 policy, outer event verification |
| `profiles.ts`, `errors.ts`, `rpc.ts` | Profile definitions, protocol errors, request correlation and dedupe |
| `methods/registry.ts`, `controls.ts`, `selection.ts`, `provider-event.ts` | Method registration, active controls, directional selection, EIP-1193 events |
| `session/session.ts`, `pairing.ts`, `handshake.ts`, `connect-responder.ts`, `inbound.ts`, `reconnect.ts`, `state.ts`, `types.ts`, `utils.ts` | Session facade, invitation claim, handshake validation, confirmation, inbound dispatch, reconnect, state machine |
| `session/chunk*.ts` | Chunk preparation, readiness, staging, reassembly, and limits |

## Invitation and envelopes

- `dapp` and `whisper` are selected by URI scheme and validated against the
  session profile.
- URIs contain one 32-byte secret in 64 lowercase hex characters without `0x`,
  1..8 normalized relays, a role, and a chain default of `1`. `connect=v1` may
  carry an inline envelope CID (`v1:<cid>`) or `manifest=<cid>`; both together
  are invalid. Relative manifest paths require a resolved origin. Optional
  repeated `pq=` suites (`ml-kem-768`, `ml-kem-1024`) require `envelope=nip59`
  (direct `nip44` is rejected with `pq`) and pair with a 64-byte (`128`-hex)
  hybrid key (`k1_32B ‖ pq_digest_32B`) or singleton 43-char base64url `pqk=`
  commitment (not both).
- Relays may use `wss`, loopback `ws`, or a version-3 `.onion` host. `.onion`
  support is a client capability, not an additional URI field.
- Transport keys are ephemeral 64-character lowercase hex values (32 bytes
  classical) or 128-character lowercase hex values (`k1_32B ‖ pq_digest_32B`
  for hybrid PQ invitations).
- `nip59` uses ephemeral kind `21059` at retention `0` or stored kind `1059`
  with outer NIP-40 expiry `1..300` seconds. `nip44` uses direct kind `24133`
  and requires retention `0`.
- NIP-59 seals use kind `13`; the rumor uses kind `24133` and one NIP-40
  expiration no later than 600 seconds. Seal timestamps are randomized into the
  past within the NIP-59 two-day window. Ephemeral `21059` wraps stay within 60
  seconds of send time so relays with short ephemeral lifetimes accept them;
  stored `1059` wraps may use the full window.
- Direct events use `created_at` in `[now - 600, now + 300]`.
- Every signed layer is verified before decryption. Rumor ID, signer binding,
  and expiration are checked before dispatch.
- The outer `p` and NIP-40 `expiration` tags contain exactly two strings.
- Publishing targets one relay at a time, rotates relays across events, fails
  over on rejection, and cools down rejected relays. A failure message lists
  bounded per-relay causes while retaining `AggregateError`.

## Pairing and admission

- Relay intersection is the normalized non-empty shared set. A relay is
  admitted by EOSE without a read failure; later CLOSED/read failures revoke
  that relay. Readiness requires at least one admitted relay after all
  attempted relays reach EOSE or fail. The inviter advertises only admitted
  relays and the consumer sends only admitted relays in `Connect.relays`.
  NIP-67 `auth` hints fail admission; an initial `auth-required:` close may be
  retried after NIP-42 authentication.
- The first valid `session_connect` atomically claims the secret. Invalid,
  wrong-secret, expired, or mismatched connects are dropped without a reply.
  A valid connect with an empty intersection returns the inviter to `idle`.
- While `connecting`, up to 32 requests from the bound peer are buffered and
  replayed on activation.
- `dapp` and `whisper` require sorted distinct `methods` in Connect and Accept.
  The session stays in `connecting` until a bound-peer `session_capabilities`
  reply echoes the published `Accept.methods` snapshot. The inviter activates
  after publishing the reply; the consumer activates after receiving a matching
  reply. An Accept relay set MUST be nonempty and a subset of the intersection.
- One attempt deadline starts at secret claim and covers Accept publication and
  confirmation. Confirmation, reconnect confirmation, and close sends are
  bounded by `min(connectTimeoutMs, 5 s)`.
- A timed-out waiter does not cancel a pending pairing while another waiter
  remains. The final timed-out waiter clears a pending connect.
- An inviter times out an unanswered confirmation after publishing Accept.
- URI `expiry` and chain suffix are canonical decimals without leading zeros.

## Controls and requests

- `session_connect`, `session_capabilities`, `session_select`,
  `session_reconnect`, `session_ping`, and `session_close` use closed params.
- Request IDs are positive integers unique per direction. Dedupe `(sender, id)`
  for at least 900 seconds with a 4,096-entry cap. Completed response IDs are
  retained for 900 seconds so late duplicates are ignored.
- Responses carry exactly one of `result`, `error`, or `chunks`. The `chunks`
  variant requires selected `session_chunk` in that direction.
- Base controls always match: `session_connect`, `session_capabilities`,
  `session_select`, `session_ping`, and `session_close`.
- Optional controls are advertised in Connect/Accept and selected per direction:
  `session_batch`, `session_event` (`dapp` only), and `session_reconnect`
  (requires `Channel.createRotation`). Unselected calls return `4100`.
- Chunk controls (`session_chunk`, `session_chunk_ready`) are required
  capabilities. `Session.select()` includes them, and selection rejects replies
  missing either. `requestChunked()` explicitly fragments an application
  request; selected responses chunk automatically when they exceed one event.
- `session_batch` is non-atomic, preserves order, and rejects controls, nested
  batches, `wallet_sendCalls`, account/permission/subscription/chain methods,
  and any `session_*` name. Wholly rejected batches return `-32602` without
  dispatch. Non-JSON-serializable handler results return per-item `-32603`.
- A malformed request `chainId` returns `-32602` without closing. Malformed
  active controls close the session except batch, chunk validation, and chunk
  ready failures.
- `session_event` under `whisper` returns `4200`; malformed `dapp` events close.
- Failed response publishes leave the session open. A `connect` reply failure
  resets to `idle`; a `close` reply failure still closes locally.
- `state.remoteOrigin` carries the peer-claimed origin and clears on `idle`.

## Reconnect and close

`Session.reconnect()` uses `Channel.createRotation()`, which generates a fresh
transport key. The old signature authorizes the new key; the proposer keeps old
and new subscriptions until a ping signed by the new key returns `true`. When
PQ is active, `session_reconnect` also rotates the ML-KEM key (`pq: { suite, ek }`
/ `pq: { suite, ct }`), chaining directional `(k_i2r, k_r2i)` SHAKE256 keys into
fresh epoch keys and rejecting classical downgrades. Selections and relay
intersection are preserved. Simultaneous proposals are resolved by the lower
previous transport key; the losing proposer waits for the winner. Reconnect
returns `-32002` (`code = -32002` locally as well) while outbound requests,
inbound handlers, batch work, chunks, or an empty overlap make it busy. Close
rejects pending work after acknowledgement or a bounded local timeout and
notifies `Session.onClose` listeners once.

## Chunk implementation limits

- Header: 1..256 distinct lowercase 64-hex event IDs, `totalBytes` 1..4 MiB,
  lowercase 64-hex SHA-256, `timeoutMs` 1..120,000 ms.
- Readiness wait: at most 20 seconds. Header and chunk events are sized for the
  strictest NIP-11 limits in the intersection.
- At most four transfers and 4 MiB of chunk bytes are pending per session.
- Stored NIP-59 receivers perform one bounded stored-ID lookup at the deadline.
- Event IDs are verified against the header; reassembly verifies order, length,
  and SHA-256 before strict UTF-8 JSON parsing.
- `ipld_get` and chunk payloads are separate from node-level block exchange.

## NIP-11 and relay observations

`Transport({ relayInfo: true })` fetches relay NIP-11 documents, applies the
strictest `limitation` values, derives the randomized-past offset from
`created_at_lower_limit`, and fails closed when that limit is in the future.
`created_at_lower_limit` is interpreted as both absolute timestamp and
past-offset duration; the stricter value applies. Positive retention requires
NIP-11 evidence with NIP-40 support from every target relay. Missing or failed
relay info fails readiness, sends, and stored subscriptions. Relay changes fetch
replacement metadata before readiness or publishing and prune removed entries.
`relayPolicy()` reports `authRequired`, `restrictedWrites`, and
`paymentRequired`. Application `authSigner` signs NIP-42 challenges with an
independent key. Read failures exclude that relay from admission; readiness
fails when no relay remains admitted.

Default local limits are a 65,536-byte signed EVENT frame, 32,768 content
characters, and 32 outer tags unless a relay advertises stricter limits. At most
256 outbound requests may be pending per session.

## Envelope and timeout behavior

`idleTimeoutMs` closes an active session after the configured silence; `0`
disables it. The timeout is local policy and is not sent in the URI or
handshake. `envelope=nip44` uses direct kind `24133` with retention `0`; extra
rumor tags and mismatched `session_connect` envelopes reject. Unknown URI
parameters reject. NIP-44 defines encryption only; storage and relay
authorization remain NIP-59/NIP-40/NIP-42 concerns.

## Dependencies and tests

Core depends on `nostr-tools` and `@noble/hashes`. Event hashing, signatures,
NIP-44, NIP-59 rumor creation, NIP-19, filters, and URL normalization use
`nostr-tools`. Kind `21059` is defined locally because the installed
`nostr-tools` build does not export it. `buildEvent` constructs seals and wraps
directly to enforce strict timestamps, kinds, tags, and expiration checks.

Implemented behavior is covered by `core/tests/ercx/` and
`core/tests/common/`. Local vectors do not establish independent
interoperability.
