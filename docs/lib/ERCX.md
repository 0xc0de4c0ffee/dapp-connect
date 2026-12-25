# ERC-X core module

Status: current core implementation; `dapp` and `whisper` profiles use
invite-selected envelopes and a `session_capabilities` pairing confirmation.
There is no legacy profile or fallback. Local tests do not prove full
[Dapp Connect](../DAPP-CONNECT.md) conformance or independent interoperability.

`core/src/` is a separate implementation from standard NIP-46. Standard
`bunker://` and `nostrconnect://` remain on `sdk/src/nostrconnect/`; ERC-X
parsers reject them and NIP-46 parsers reject ERC-X links. ERC-X is
conceptually derived from Nostr Connect's NIP-44/kind `24133` transport model
but defines its own invitation, controls, and envelopes; see the
[protocol comparison](../PROTOCOL.md).

## Module layout

| Module | Surface |
|---|---|
| `wire/types.ts` | Wire types, limits, and constants |
| `wire/validation.ts` | Request/response and control validation, chain normalization, method and `session_` namespace checks |
| `wire/uri.ts` | Connector URI parse/create and re-exports |
| `wire/uri-authority.ts` | Authority, origin, and relay URL validation |
| `wire/uri-manifest.ts` | Canonical manifest CID or `./` path validation |
| `wire/uri-query.ts` | Repeated query-key parsing and singleton checks |
| `wire/limits.ts` | Relay event limits and strictest-merge helpers |
| `wire/envelope.ts` | NIP-59/direct event build/open, recipient and expiration checks |
| `wire/base64url.ts`, `wire/secret.ts` | Browser-safe base64url and connector secrets |
| `transport/channel.ts` | `Channel` extensions over `ConnectionChannel` |
| `transport/connection.ts` | `Transport` facade: relay/subscription lifecycle and inbound wiring |
| `transport/outbound.ts` | `OutboundPublisher`: event sizing, signing, prepare/publish, stale checks |
| `transport/relay-policy.ts` | NIP-11 info cache, pruning, policy, and NIP-40 evidence |
| `transport/receive.ts` | Shared outer-event verification, limits, expiry, and decryption |
| `profiles.ts` | `SessionProfile`: `dapp`/`whisper` (`providerEvents`; default `dapp`) |
| `errors.ts` | `ProtocolError`, `DropRequest`, `BurnedInvite`, `ReconnectSuperseded`, closed/empty param and error/timeout helpers |
| `rpc.ts` | `RpcExchange`: outbound numeric-id request correlation, send, timeout, and response matching; `RequestTracker`: pending/completed correlation and received-ID dedupe |
| `methods/registry.ts` | `MethodRegistry`, `Handler`, `BATCH_EXCLUDED`: application method registry and batch/event dispatch |
| `methods/controls.ts` | `SessionControls`: active-session control admission and dispatch against selection, optional controls, and the method registry |
| `methods/selection.ts` | `Selection`: directional inbound/outbound method selection |
| `methods/provider-event.ts` | `ProviderEvent` union and EIP-1193 runtime validation (`providerEvent`) |
| `session/session.ts` | `Session`: public facade, lifecycle, key rotation, subscriptions, activation, sender binding, reconnect control transitions, `requestChunked` |
| `session/chunk.ts` | `Chunks` facade: bounded session_chunk/session_chunk_ready transfer |
| `session/chunk-incoming.ts` | Incoming staging, readiness handshake, and reassembly |
| `session/chunk-outgoing.ts` | Outgoing request/response preparation and readiness publication |
| `session/chunk-types.ts` | Chunk transfer types, validation helpers, and shared capacity budget |
| `session/pairing.ts` | `Pairing`: invite secret claim, early-request buffer, session waiters, pairing deadline, and attempt-scoped publish transitions; no transport or peer authority |
| `session/handshake.ts` | Stateless Connect/Accept/capability-echo parsing and validation; no session state or claim |
| `session/connect-responder.ts` | Inviter-side Connect claim, relay intersection, and confirmation deadline |
| `session/inbound.ts` | `Inbound`: inbound record parsing, chunk routing, dispatch, response publish, and in-flight accounting through endpoint hooks |
| `session/reconnect.ts` | `ReconnectCoordinator`: outgoing/incoming reconnect, overlap, timeout, and waiters; plus stateless `reconnectResult`/`reconnectProposal` wire validators |
| `session/state.ts` | `SessionStateMachine`: explicit idle → connecting → active ⇄ reconnecting → closed |
| `session/types.ts` | `SessionState`, `SessionOptions`, handshake aliases; re-exports `ProviderEvent`/`Handler` |
| `session/utils.ts` | Relay intersection and relay-set comparison |

Package subpath: `dapp-connect/ercx`.

## Invariants

- `connect=v1` selects the parser; `dapp` and `whisper` share the pairwise
  transport. A session's configured profile must match its URI scheme. There is
  no fallback to NIP-46 or any legacy scheme.
- URIs carry one 32-byte secret as 64 lowercase hex characters without `0x`, 1-8
  normalized relays, a role, and a chain default. Omitted chain means `1`.
  `connect=v1` may carry an inline envelope CID (`v1:<cid>`); `manifest=<cid>`
  is the equivalent field form and both together are invalid. A relay may be
  `wss`, loopback `ws`, or a v3 `.onion` host; `.onion` is a client capability,
  not a new wire field.
- Transport keys are ephemeral 64-character lowercase hex.
- Envelope selection is session-scoped and mutually exclusive:
  - `nip59` with ephemeral kind `21059` at retention `0`, or stored kind `1059`
    with a 1..300 second NIP-40 outer expiration;
  - `nip44` direct kind `24133` (NIP-46 kind, NIP-44-encrypted), requiring retention `0`.
  There is no fallback between profiles.
- NIP-59 uses seal kind `13`; ERC-X's encrypted rumor reuses NIP-46 kind `24133`. The rumor carries
  one NIP-40 expiration no later than 600 seconds. Outer/seal times are
  randomized into the past with a CSPRNG and checked against the NIP-59 two-day
  window.
- Direct mode requires a `created_at` within `[now - 600, now + 300]`; NIP-59
  wraps keep the two-day window.
- Wrapper and seal are signature-verified before the next decryption. The rumor
  ID, signer binding, and expiration are verified before RPC handling.
- Direct mode verifies the signed kind `24133` event before NIP-44 decryption.
- Outer `p` and NIP-40 `expiration` tags have exactly two string values; extra
  tag elements are rejected, including on direct events.
- Relays are the normalized non-empty intersection. NIP-42 keys are never
  forwarded. `RelayPool` isolates sockets by auth identity; `RelayScope` rotates
  the pool identity on transport key rotation and holds per-subscription leases
  so overlap subscriptions keep their socket and key pair until closed.
- The invite secret is claimed atomically by the first `session_connect` that
  passes scalar/member checks; wrong-secret, expired, malformed-relay, or
  mismatched connects are dropped without reply and leave the invitation
  claimable. A valid secret with an empty relay intersection burns the invite
  to `idle` by design. While
  `connecting`, up to 32 early requests from the bound peer are buffered and
  replayed once `active`.
- `dapp` and `whisper` carry a required canonical `methods` list in
  `Connect`/`Accept` and stay connecting until a bound-peer
  `session_capabilities` reply echoing the `Accept.methods` snapshot is
  published in the invitation envelope. The inviter activates after successful
  reply publication; the consumer activates only after receiving a matching
  echo. Publication does not prove peer receipt. A received Accept relay set
  must be nonempty and a subset of the local/invitation intersection before the
  confirmation reply publishes. One attempt deadline armed at secret claim
  covers Accept publication and confirmation, and a delayed publication from an
  expired attempt cannot activate a replacement attempt.
- A timed-out pairing waiter does not cancel a still-pending pairing while
  another waiter remains; the final timed-out waiter clears a pending connect.
- An inviter independently times out an unanswered confirmation after
  publishing Accept, even without a waiting caller; the claimed invitation is
  not reused.
- URI `expiry` and chain suffix are canonical decimals without leading zeros;
  `manifest` is a canonical base32 CIDv1 `dag-cbor` CID or bounded `./` path.
- `session_connect` params/result, `session_select` params, `session_reconnect`
  params/result, and the `{}` params of `session_capabilities`, `session_ping`,
  and `session_close` are closed objects.
- `state.remoteOrigin` carries the peer's claimed origin (context only; cleared
  on `idle`).
- Received requests dedupe `(sender, id)` for ≥900 s (cap 4,096; full table
  drops new requests). Completed response IDs are also retained for 900 s
  (cap 4,096) so late duplicates are ignored rather than closing the session.
  `session_connect` skips dedupe while `connecting`; an accepted connect is
  recorded so stored replays after activation are dropped.
- Failed response publishes are dropped without closing the session (`connect`
  reply failure resets to `idle`; `close` reply failure still closes locally).
- `session_event` on `whisper` returns `4200`; malformed `dapp` events close.
- Request IDs are positive integers correlated per direction.
- Application method scope starts empty; URI `methods` is advisory, and the
  `Connect`/`Accept` `methods` lists advertise support without selecting
  anything. `session_select` is directional transport admission, not
  authorization.
  Base controls (`session_connect`, `session_capabilities`, `session_select`,
  `session_ping`, `session_close`) are always available; `session_ping` is
  required during reconnect confirmation. Optional controls —
  `session_batch`, `session_event` (`dapp` only),
  and `session_reconnect` — must
  be supported locally and selected per direction before use; unselected calls
  reply `4100` without closing. `session_reconnect` additionally requires
  `Channel.createRotation` and is neither advertised nor selectable without
  it. Chunk controls are always advertised when the channel supports
  prepared events, verified outer IDs, relay sizing, and readiness;
  `optionalControls` cannot disable them. Every profile rejects channels
  without these primitives and peers omitting either control in Connect or
  Accept. `remoteCapabilities()` probes the peer. `session.requestChunked()`
  sends a chunked application request over `session_chunk`/`session_chunk_ready`;
  both must be advertised and selected. When response chunking is selected, a
  response that cannot fit one event is chunked automatically. Requests never
  fragment implicitly, and there is no fallback path. `Session.select()` includes
  both chunk controls with the offered methods and rejects a reply missing
  either before changing outbound selection; incoming offers missing either are
  rejected.
- `session_batch` is non-atomic, preserves order, and rejects controls, nested
  batches, `wallet_sendCalls`, account/permission/chain/subscription methods
  (`eth_requestAccounts`, `eth_subscribe`, `eth_unsubscribe`, `wallet_connect`,
  `wallet_disconnect`, `wallet_requestPermissions`, `wallet_revokePermissions`
  (wallet extension), `wallet_requestExecutionPermissions`,
  `wallet_revokeExecutionPermission`, `wallet_grantPermissions` (non-standard),
  `wallet_addEthereumChain`, `wallet_switchEthereumChain`). Any `session_*` name
  is reserved against registration, batch admission, and control dispatch;
  batch `{requests}` and event `{name, value}` objects reject unknown members.
- A wholly rejected `session_batch` returns `-32602` without dispatching an item
  or closing the session. A handler result that is `undefined` or otherwise not
  JSON-serializable is a per-item `-32603` error and the batch reply stays
  successful.
- Reconnect is refused (`-32002`; local rejection carries the same `code`) while
  an inbound application handler or batch execution is still pending, not only
  while outbound requests are pending, in both directions; an empty relay overlap also
  answers `-32002` without disturbing the active session. Malformed request
  `chainId` returns `-32602` without closing. The proposer requires the new-key ping to return `true`, and the
  receiver validates empty ping params before consuming the reconnect plan.
- `common/relay-subscription.ts` is the owned versioned relay-subscription
  seam. On real pools it subscribes per relay, captures NIP-67 EOSE hints from
  raw frames, exposes per-relay CLOSED reasons, and retries an initial
  `auth-required:` close once when an `onauth` signer succeeds. One raw-frame
  observer is shared per socket with per-subscription hint slots. Aggregate
  test doubles project oneose/onclose to the same per-relay shape. Stored-ID
  lookups use the same seam and settle only after every relay reaches EOSE or
  closes.
- Readiness requires every relay to reach EOSE without a read failure and is
  revoked by any later CLOSED/read failure; NIP-67 `auth` hints fail admission.
  `Transport.close()` disposes its subscription handles and marks callbacks
  inactive.
- `fetchRelayInfo` enforces a maximum response body while reading and rejects
  oversized or invalid JSON before parsing. `Transport.setRelays` prunes cached
  relay info for removed relays and ignores stale in-flight fetches; relays
  still referenced by overlap subscriptions keep their info.

`Transport.prepareEvent` signs and sizes exact events; `publishPrepared`
consumes the handle before publishing, so an uncertain publish is never
retried with that handle. Metadata supplies authenticated outer IDs; the
NIP-59 outer pubkey is disposable and MUST NOT identify the peer.
`Chunks` bounds staging and performs one stored-ID lookup at the deadline
for retained NIP-59 sessions. See the
[wire definition](../DAPP-CONNECT.md#chunked-requests-and-responses).
Proposed one-way indexed delivery is
in [SIMPLE-CHUNKS](../research/SIMPLE-CHUNKS.md); a separate recipient-key experiment
is in [ROUTING](../research/ROUTING.md). Neither is active session behavior.

## Implemented

| Behavior | Test |
|---|---|
| URI create/parse, authority, origin, chain, limits | `core/tests/ercx/uri.test.ts` |
| Relay subscription seam, NIP-67 hints, NIP-42 auth retry, per-relay CLOSED | `core/tests/common/relay-subscription.test.ts`, `core/tests/ercx/transport.test.ts` |
| NIP-59 and direct envelope, decryption order, recipient filtering | `core/tests/ercx/transport.test.ts` |
| Connect, intersection, selection, request, batch, events, close | `core/tests/ercx/session.test.ts` |
| Atomic secret claim, invite expiry, silent connect drops, early-request buffer, publish-failure paths, closed objects | `core/tests/ercx/session-hardening.test.ts` |
| Response sender binding, malformed-control close, chain suffix | `core/tests/ercx/session.test.ts` |
| Reconnect key rotation and selection preservation | `core/tests/ercx/session.test.ts`, `core/tests/ercx/relay.test.ts` |
| Browser-safe base64url for padding and ENS origin rules | `core/tests/ercx/uri.test.ts` |

## Implemented reconnect

`Session.reconnect()` uses `Channel.createRotation()`; `Transport`
implements it with a fresh transport key. The old signature authorizes the new
key, the proposer keeps old and new subscriptions during confirmation, the
receiver confirms with a ping from the new key, and relay intersections and
method selections are preserved. `session/reconnect.ts` owns the outgoing
proposal, incoming confirmation, overlap subscription, timeout, and superseded
waiter state. Simultaneous proposals are resolved by the
lower current transport key; the losing proposer cancels its own request and
waits for the winner's confirmation. Connect, request, and pairing waits
default to 30 s; capability-confirmation, reconnect-confirmation, and close
sends are bounded to `min(connectTimeoutMs, 5 s)`.

## NIP-11

`Transport({ relayInfo: true })` fetches `application/nostr+json` documents,
reads fields from the standard `limitation` object, merges the strictest
message/content/tag limits, derives the maximum randomized past offset from
`created_at_lower_limit`, and fails closed if that lower limit is in the future.
The `created_at_lower_limit` field is handled as possibly absolute or a
past-offset duration; the stricter of `now - created_at_lower_limit` and
`created_at_lower_limit` is used, and `0` means no lower bound. That dual
interpretation is a local compatibility heuristic, not a NIP-11 guarantee;
verify it against the relay's actual response. `payment_required` is reported through
`relayPolicy()` for host policy rather than rejecting an attempted publish.
Positive retention requires NIP-11 evidence from every target relay:
`supported_nips` must include 40, and missing or failed relay information
fails readiness, `canSend`, `send`, and stored subscriptions closed.
Relay limits and policies must be checked against current NIP-11 responses;
historical public-relay measurements are not availability guarantees.
`relayPolicy()` exposes `authRequired`, `restrictedWrites`, and
`paymentRequired` for application policy. Authentication
continues through NIP-42; an optional application `authSigner` signs challenges
with a key other than the transport key, and custom authorization hooks remain
application-owned. Relay changes fetch the replacement relay set before readiness
or publishing proceeds and recompute policy from the active set.
Initial readiness fails if any relay closes or reports a read failure before
EOSE, so an unsupported filter or relay policy cannot silently proceed.
When discovery is enabled, events received before the NIP-11 requests settle are
queued for validation; they never bypass the advertised limits with defaults.
Core defaults to a 65,536-byte signed `EVENT` frame, 32,768 content characters,
and 32 outer tags unless a relay advertises stricter limits; at most 256 outbound
requests may be pending per session. These are local resource settings, not new invitation fields.

## Envelope modes

`Transport({ envelope, retention })` and `session_connect` share the same
selection. `envelope=nip59` with `retention=0` uses ephemeral kind `21059`;
positive retention switches to kind `1059` with that NIP-40 outer lifetime and
requests one bounded stored replay page of at most 100 events; there is no
cursor or continuation state. Ordinary requests remain single-event; selected
response chunking may expand a large result. Compression is not defined;
requests never fragment implicitly (callers use `requestChunked()`); selected
responses chunk automatically when they cannot fit one event, using the required
`session_chunk`/`session_chunk_ready` pair described above.
`envelope=nip44` uses direct kind
`24133` and requires retention `0`. Receivers reject extra rumor tags and enforce the outer
expiration after decryption. The session applies the selection before
subscribing and rejects any mismatch in `session_connect`.

- NIP-44 is encryption only; it defines no kind, expiration, storage, or relay
  authorization. Stored/auth-gated delivery is the NIP-59 `1059` path with
  NIP-40 expiration and NIP-42 access. Direct mode reuses NIP-46 kind `24133`
  and is retention `0`.

`idleTimeoutMs` optionally closes an active session after that much silence; `0`
disables it. The timeout is local policy and is not sent in the URI or handshake.

There is no tag-only route. Unknown URI parameters, including legacy `route`,
`encrypt`, and `storage`, are rejected; recipient routing uses the standard `p`
tag in every mode.

## Nostr standards reuse

Event hashing, signatures, NIP-44, NIP-59 rumor creation, NIP-19, NIP-01
filters, and URL normalization use `nostr-tools`; kinds `13`, `1059`, and
`24133` come from `nostr-tools/kinds`. Kind `21059` is defined locally in
`wire/types.ts` because the installed `nostr-tools` build does not export it, but
its event semantics are NIP-59's ephemeral gift wrap. ERC-X adds the
retention-`0` profile that uses `21059`, the outer stored `expiration`
computed from `retention`, and the closed envelope/tag shapes.

`buildEvent` constructs the seal and wrap directly because `createSeal`
fixes its timestamp and `createWrap` fixes kind `1059`, and `unwrapEvent`
skips the local rumor/expiration checks; the strict envelope stays local.
`BunkerSigner` is role-asymmetric NIP-46 with string ids, `ping`, and
`connect`, so it cannot be reused for the symmetric pairwise session.
`randomPastTimestamp`
is parameterized by the active relay limits. Core checks NIP-40 expiration
directly; the SDK NIP-46 module keeps a local mirror of `nip40.isEventExpired`
because published `nostr-tools` packages omit `./nip40` from their `exports`
map.

## Not implemented

- Independent-peer interoperability certification; the external harness accepts
  `EXTERNAL_ERCX_URI` but needs a run against another implementation.
