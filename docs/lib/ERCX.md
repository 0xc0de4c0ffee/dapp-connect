# ERC-X core module

Status: current core implementation; `dapp` and `whisper` profiles now use
invite-selected envelopes and pairing ping confirmation. The legacy `web3`
profile remains distinct; local tests do not prove full
[Dapp Connect](../DAPP-CONNECT.md) conformance or independent interoperability.

`core/src/ercx/` is a separate implementation from standard NIP-46. Standard
`bunker://` and `nostrconnect://` remain on `sdk/src/nostrconnect/`; ERC-X
parsers reject them and NIP-46 parsers reject ERC-X links.

## Public API

| Module | Surface |
|---|---|
| `types.ts` | Wire types, limits, and constants |
| `validation.ts` | Request/response and control validation, chain normalization, method and `session_` namespace checks |
| `channel.ts` | `ErcXChannel` extensions over `ConnectionChannel` |
| `uri.ts` | Connector URI parse/create; authority, origin, relay, manifest, and query rules |
| `relay-info.ts` | ERC-X NIP-11 defaults and limit merge |
| `base64url.ts`, `secret.ts` | Browser-safe base64url and connector secrets |
| `envelope.ts` | Event construction/opening, outer tag and relay-limit checks |
| `transport.ts` | `ErcXTransport`: relay/subscription lifecycle and publish/receive |
| `session.ts` | `ErcXSession`: public facade, lifecycle, handshake, reconnect, dispatch |
| `session-types.ts` | Public handler/options, handshake aliases, and pending types |
| `session-methods.ts` | Application method registry, batch/event dispatch, provider-event validation |
| `session-selection.ts` | Directional inbound/outbound method selection |
| `session-payload.ts` | Bounded oversized-request staging, hashing, and commit |
| `session-requests.ts` | Pending/completed correlation and received-ID dedupe |
| `session-reconnect.ts` | Outgoing/incoming reconnect, overlap, timeout, and waiter coordination |
| `session-state.ts` | Explicit idle → connecting → active ⇄ reconnecting → closed state machine |
| `session-utils.ts` | Relay intersection, method normalization, wire error mapping |

Package subpath: `dapp-connect/ercx`.

## Invariants

- `connect=v1` selects the parser; `web3`, `dapp`, and `whisper` share the pairwise
  transport. A session's configured profile must match its URI scheme. There is
  no fallback to NIP-46.
- URIs carry one 32-byte secret as 64 lowercase hex characters without `0x`, 1-8
  normalized relays, a role, and a chain default. Omitted chain means `1`.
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
  passes scalar/member checks; wrong-secret, expired, or mismatched connects
  are dropped without reply, and a valid secret with an empty intersection
  burns the invite to `idle`. Relay-list normalization currently runs after
  the claim, so malformed relays also consume it; see
  [open gaps](../TASK.md#open-local-gaps). While
  `connecting`, up to 32 early requests from the bound peer are buffered and
  replayed once `active`.
- `dapp` and `whisper` stay connecting until a bound-peer `session_ping` reply
  is published in the invitation envelope; a missing reply cannot activate
  application handlers. A received Accept relay set must be nonempty and a
  subset of the local/invitation intersection before ping publication. Legacy
  `web3` retains its pre-draft activation rule. One attempt deadline armed at
  secret claim covers Accept publication and confirmation, and a delayed
  publication from an expired attempt cannot activate a replacement attempt.
- A timed-out pairing waiter does not cancel a still-pending pairing while
  another waiter remains; the final timed-out waiter clears a pending connect.
- An inviter independently times out an unanswered `dapp` or `whisper`
  confirmation after publishing Accept, even without a waiting caller; the
  claimed invitation is not reused.
- URI `expiry` and chain suffix are canonical decimals without leading zeros;
  `manifest` is a canonical base32 CIDv1 `dag-cbor` CID or bounded `./` path.
- `session_connect` params/result, `session_select` params, `session_reconnect`
  params/result, and the `{}` params of `session_capabilities`, `session_ping`,
  and `session_close` are closed objects.
- `state.remoteOrigin` carries the peer's claimed origin (context only; cleared
  on `idle`).
- Received requests dedupe `(sender, id)` for ≥900 s (cap 4,096; full table
  drops new requests). `session_connect` skips dedupe while `connecting`; an
  accepted connect is recorded so stored replays after activation are dropped.
- Completed payload replies are cached for 120 s (at most 64); consumed transfer
  IDs remain blocked for 900 s (at most 4,096) even after reply eviction. When
  the consumed-ID table is full, a new commit fails before handler execution.
- Failed response publishes are dropped without closing the session (`connect`
  reply failure resets to `idle`; `close` reply failure still closes locally).
- `session_event` on `whisper` returns `4200`; malformed `dapp` or legacy
  `web3` events close.
- Request IDs are positive integers correlated per direction.
- Application method scope starts empty; URI `methods` is advisory.
  `session_select` is directional transport admission, not authorization.
  Base controls (`session_connect`, `session_capabilities`, `session_select`,
  `session_ping`, `session_close`) are always available; `session_ping` is
  required during reconnect confirmation. Optional controls —
  `session_batch`, `session_event` (`dapp` and legacy `web3` only),
  `session_reconnect`, and the
  oversized-request pair `session_payload_part`/`session_payload_commit` — must
  be supported locally and selected per direction before use; unselected calls
  reply `4100` without closing. `optionalControls` can disable them locally;
  `remoteCapabilities()` probes the peer. `session.requestLarge()` sends a
  chunked+hash-committed application request when the payload controls are
  selected; nothing is fragmented implicitly.
- `session_batch` is non-atomic, preserves order, and rejects controls, nested
  batches, `wallet_sendCalls`, account/permission/chain/subscription methods
  (`eth_requestAccounts`, `eth_subscribe`, `eth_unsubscribe`, `wallet_connect`,
  `wallet_disconnect`, `wallet_requestPermissions`, `wallet_revokePermissions`
  (wallet extension), `wallet_requestExecutionPermissions`,
  `wallet_revokeExecutionPermission`, `wallet_grantPermissions` (non-standard),
  `wallet_addEthereumChain`, `wallet_switchEthereumChain`). Any `session_*` name
  is reserved against registration, batch admission, and payload dispatch;
  batch `{requests}` and event `{name, value}` objects reject unknown members.
- Reconnect is refused with `-32002` while an inbound application handler is
  still executing, not only while outbound requests are pending, in both
  directions. The proposer requires the new-key ping to return `true`, and the
  receiver validates empty ping params before consuming the reconnect plan.
- Readiness fails if any live subscription closed before `EOSE` even when
  `ready()` is called later. `ErcXTransport.close()` disposes every
  subscription handle it owns and marks its callbacks inactive.
- Completed payload transfers bind their validated `totalBytes`, `sha256`, and
  `partsRoot`; a conflicting retry is rejected instead of returning the cached
  result. Cached results are bounded in aggregate serialized bytes, and
  eviction keeps the consumed marker without re-execution.
- `fetchRelayInfo` enforces a maximum response body while reading and rejects
  oversized or invalid JSON before parsing.

The optional request-chunk wire and replay bounds are specified in
[ERC-X request chunking](ERCX-CHUNKING.md). Proposed one-way indexed delivery is
in [SIMPLE-CHUNKS](../research/SIMPLE-CHUNKS.md); a separate recipient-key experiment
is in [ROUTING](../research/ROUTING.md). Neither is active session behavior.

## Implemented

| Behavior | Test |
|---|---|
| URI create/parse, authority, origin, chain, limits | `core/tests/ercx/uri.test.ts` |
| NIP-59 and direct envelope, decryption order, recipient filtering | `core/tests/ercx/transport.test.ts` |
| Connect, intersection, selection, request, batch, events, close | `core/tests/ercx/session.test.ts` |
| Atomic secret claim, invite expiry, silent connect drops, early-request buffer, publish-failure paths, closed objects | `core/tests/ercx/session-hardening.test.ts` |
| Response sender binding, malformed-control close, chain suffix | `core/tests/ercx/session.test.ts` |
| Reconnect key rotation and selection preservation | `core/tests/ercx/session.test.ts`, `core/tests/ercx/relay.test.ts` |
| Browser-safe base64url for padding and ENS origin rules | `core/tests/ercx/uri.test.ts` |

## Implemented reconnect

`ErcXSession.reconnect()` uses `ErcXChannel.createRotation()`; `ErcXTransport`
implements it with a fresh transport key. The old signature authorizes the new
key, the proposer keeps old and new subscriptions during confirmation, the
receiver confirms with a ping from the new key, and relay intersections and
method selections are preserved. `session-reconnect.ts` owns the outgoing
proposal, incoming confirmation, overlap subscription, timeout, and superseded
waiter state. Simultaneous proposals are resolved by the
lower current transport key; the losing proposer cancels its own request and
waits for the winner's confirmation. Connect and request waits default to 30
seconds; reconnect confirmation and close handshakes use a five-second bound.

## NIP-11

`ErcXTransport({ relayInfo: true })` fetches `application/nostr+json` documents,
reads fields from the standard `limitation` object, merges the strictest
message/content/tag limits, derives the maximum randomized past offset from
`created_at_lower_limit`, and fails closed if that lower limit is in the future.
The `created_at_lower_limit` field is handled as possibly absolute or a
past-offset duration; the stricter of `now - created_at_lower_limit` and
`created_at_lower_limit` is used, and `0` means no lower bound. That dual
interpretation is a local compatibility heuristic, not a NIP-11 guarantee;
verify it against the relay's actual response. `payment_required` is reported through
`relayPolicy()` for host policy rather than rejecting an attempted publish.
Positive retention is rejected when a relay publishes `supported_nips`
without NIP-40.
Relay limits and policies must be checked against current NIP-11 responses;
historical public-relay measurements are not availability guarantees.
`relayPolicy()` exposes `authRequired`, `restrictedWrites`, and
`paymentRequired` for application policy. Authentication
continues through NIP-42; an optional application `authSigner` signs challenges
with a key other than the transport key, and custom authorization hooks remain
application-owned. Relay changes fetch the replacement relay set before readiness
or publishing proceeds and recompute policy from the active set.
Initial readiness fails if every subscription closes before EOSE, so an
unsupported filter or relay policy cannot silently proceed.
When discovery is enabled, events received before the NIP-11 requests settle are
queued for validation; they never bypass the advertised limits with defaults.

## Envelope modes

`ErcXTransport({ envelope, retention })` and `session_connect` share the same
selection. `envelope=nip59` with `retention=0` uses ephemeral kind `21059`;
positive retention switches to kind `1059` with that NIP-40 outer lifetime and
requests one bounded stored replay page of at most 100 events; there is no
cursor or continuation state. Ordinary payloads remain single-event and
compression is not defined; oversized requests use the negotiated
`session_payload_*` pair described above. `envelope=nip44` uses direct kind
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
`types.ts` because the installed `nostr-tools` build does not export it, but
its event semantics are NIP-59's ephemeral gift wrap. ERC-X adds the
retention-`0` profile that uses `21059`, the outer stored `expiration`
computed from `retention`, and the closed envelope/tag shapes.

`buildErcXEvent` constructs the seal and wrap directly because `createSeal`
fixes its timestamp and `createWrap` fixes kind `1059`. `randomPastTimestamp`
is parameterized by the active relay limits. Core checks NIP-40 expiration
directly; the SDK NIP-46 module keeps a local mirror of `nip40.isEventExpired`
because published `nostr-tools` packages omit `./nip40` from their `exports`
map.

## Not implemented

- Independent-peer interoperability certification; the external harness accepts
  `EXTERNAL_ERCX_URI` but needs a run against another implementation.
