# Brief — Pairwise Sessions over Nostr Relays

## Problem

Ethereum applications and wallets are specified only for the same page:
EIP-1193 describes a provider object the dapp calls, and EIP-6963 discovers
providers announced in that page. When the wallet is on another device, the
only path today is a vendor bridge, so a dapp must adopt a vendor before it can
reach a user's wallet, and two independently built wallets cannot both serve
the same dapp. The integration, not the wallet, decides who can connect, and
every bridge that carries requests also sits next to account approval without
an agreed rule separating "this peer may send me a request" from "this account
has approved it".

## Outline

| Section | Contract |
|---|---|
| Abstract | What the reader gets: an encrypted bidirectional provider session between independent implementations, and what it does not grant. |
| Motivation | The cross-device interoperability failure and the three properties a fix needs. |
| Conventions | Notation, cited standards, eight defined terms. |
| Invitation | `connect=v1` URI: grammar, fields, normalization, rejection, claim/context split. |
| Envelope | Three fixed event shapes, closed tags, pre-handling verification, no fallback. |
| Establishment | Subscribe-before-share, one-shot secret, connect/Accept, activation ping. |
| Requests and controls | Request/response shape, correlation, mandatory/optional split, selection, batch. |
| State changes | Lifecycle, reconnect with rotation and overlap, tie-break, termination. |
| Errors and limits | Codes, default bounds, relay-limit merge, auth scoping. |
| EVM profile | Effective chain, two chain-target methods, provider events, whisper separation. |
| Rationale | Why envelope in URI, why intersection, why secret is not the key, why directional, why rotation. |
| Backwards compatibility | New schemes, `connect` versioning, non-aliasing. |
| Test cases | Tables: URI parsing, envelope, establishment, selection/batch, chain, termination. |
| Security considerations | Invitation disclosure, what a session proves, relay visibility, replay/resource, authorization boundary. |

## Requirements

R1 (MUST, decision) Invitation is `dapp://` or `whisper://` with `connect=v1`;
the scheme selects the profile only, never a client/server role.

R2 (MUST, wire) Reject: unknown or duplicate query name, duplicate singleton,
`connect` other than `v1`, path other than `/`, URI over 4,096 UTF-8 bytes,
malformed percent-encoding, empty query value, `expiry` not strictly future.

R3 (MUST, wire) Singleton `role` (1..128 bytes), `secret` (`Hex64`); 1..8
`relays`; `pubkey` required unless the authority is a transport key, where it
MUST be absent. `envelope` defaults `nip59`; `retention` defaults `0` and MUST
be `0` for `nip44`.

R4 (MUST, wire) Relays are normalized `wss` URLs (loopback `ws`), without
credentials, query, or fragment, sorted and de-duplicated; a duplicate after
normalization rejects the invitation.

R5 (MUST, security) Fresh transport key and secret per invitation; a claimed,
abandoned, or superseded secret MUST NOT be reused; inviter SHOULD set `expiry`
within 600 seconds.

R6 (MUST, wire) Authority is a transport key, a 20-byte address, or a DNS or
ENS name lowercased; the chain suffix is canonical decimal, omitted when `1`.

R7 (MUST, decision) Authority, `origin`, `role`, `methods`, and `manifest` are
peer claims; no session rule may treat them as identity or permission, and a
presentation MUST NOT show them as verified without a local binding.

R8 (MUST, wire) `origin` MUST be absent with a key authority; non-loopback
origins MUST be `https`; when absent and the authority is a non-ENS DNS name,
`origin` defaults to `https://<authority>`.

R9 (MUST, decision) `methods` (max 64 unique, max 128 bytes each) is advisory
and MUST NOT gate admission; `manifest` is a reference the session MUST NOT
fetch, verify, or authorize by.

R10 (MUST, wire) Envelope fixes shape for the session: `nip59`/`0` = kind
`21059`, `nip59`/`1..300` = kind `1059`, `nip44`/`0` = signed kind `24133`.
A peer subscribes to exactly that kind filtered on its own `p` tag and sends or
accepts no other kind.

R11 (MUST, decision) After a parse, subscription, or publication failure a peer
MUST NOT retry, downgrade, or renegotiate in another envelope or retention.

R12 (MUST, wire) A NIP-59 rumor is kind `24133`, unsigned, `pubkey` equals the
seal signer, and carries exactly one `expiration` tag with
`created_at < expiration <= created_at + 600`. The seal is signed by the sender
transport key. A wrap carries exactly one `p` tag; a stored wrap also carries
exactly one `expiration` equal to send time plus `retention` and greater than
`created_at`; an ephemeral wrap carries none. Seal and wrap `created_at` values
lie in `[now - 172800 - 300, now + 300]`. Send time is the rumor's `created_at`.

R13 (MUST, wire) A direct `24133` event is signed by the sender transport key,
carries exactly one `p` tag and no `expiration`, and has `created_at` in
`[now - 600, now + 300]`. Outer tags are closed and limited to 32 two-element
tags.

R14 (MUST, security) Verify each signed layer before decrypting it; discard
without reply any event with an unexpected kind, invalid or unknown outer tag,
wrong recipient, expired rumor or wrap, a seal or wrap timestamp outside
`[now - 172800 - 300, now + 300]`, or a direct-event timestamp outside
`[now - 600, now + 300]`, before RPC handling. Peer identity is the seal signer
for `nip59` and the event signer for `nip44`.

R15 (MUST, security) `retention > 0` is permitted only when every relay in the
session set advertises NIP-40 support; otherwise the attempt fails rather than
falling back.

R16 (MUST, wire) Inviter subscribes on invitation relays and awaits readiness
before exposing the URI. Consumer subscribes on the intersection of local and
invitation relays and awaits readiness before `session_connect`; an empty
intersection fails locally without sending. If the inviter computes an empty
intersection from a received connect, it consumes the secret, returns to
`idle`, and sends no reply.

R17 (MUST, security) `session_connect` is closed `{version, role, secret,
envelope, retention, relays, origin?}`. The inviter silently drops — no reply,
no state change, no secret consumption — any connect with a wrong sender,
unclosed or invalid members, wrong version, secret, envelope, retention, role,
or expiry.

R18 (MUST, security) The first valid connect atomically claims the secret;
every later connect for that invitation, including an identical retry, gets no
reply and no state change.

R19 (MUST, wire) `Accept` is closed `{version, role, envelope, retention,
relays}`. `role`, `envelope`, `retention` equal the invitation's; relays are a
non-empty subset of the intersection. The consumer rejects a reply with a
mismatched id or sender, a differing field, or a relay outside the intersection.

R20 (MUST, wire) Only `session_ping` → `true` from the bound peer activates.
Before activation a peer MAY buffer at most 32 requests from the bound key,
replays them in receipt order, and drops the excess. After activation only the
intersection is retained.

R21 (MUST, security) Failure, rejection, timeout, or release at any
establishment step returns the peer to idle, discards attempt state including
buffered requests, and rotates its transport key; no application request may be
dispatched.

R22 (MUST, wire) `id` is a positive safe integer unique per direction; a
`Response` carries exactly one of `result` or `error`; `padding` is at most
4,096 UTF-8 bytes and is ignored for parsing, correlation, admission, and
authorization.

R23 (MUST, security) Inbound requests are correlated and deduplicated by
`(sender, id)` for at least 900 seconds in a bounded table; duplicate delivery
never executes twice; a response whose id matches no pending request from the
bound peer closes the session.

R24 (MUST, decision) `session_connect`, `session_capabilities`,
`session_select`, `session_ping`, `session_close` need no prior selection.
Every other `session_*` is optional, listed by `session_capabilities`, and
selected by the receiver for that direction before use. An unselected optional
control or application method returns `4100`; an unknown `session_*` returns
`4200`. Control params are closed: `session_ping`, `session_close`, and
`session_capabilities` take `{}`, `session_select` takes `{methods}`,
`session_reconnect` takes `{pubkey, relays?}`, and `session_batch` takes
`{requests}`; unknown members reject the control.

R25 (MUST, decision) Application methods start unselected. `session_select
{methods}` replaces the receiver's inbound set with the sorted supported
subset and returns it; the requester adopts exactly the returned list.
Repeated selection replaces, never unions. Selection is transport admission
only and MUST NOT be read as account access, permission, or approval.

R26 (MUST, wire) `session_batch` takes 1..32 items, runs ordered and
non-atomically, returns exactly one `{id, result|error}` per item. Reject the
whole batch if any item is malformed, duplicated, unselected, a control, an
account-access, subscription, permission, or chain-change method, or
`wallet_sendCalls`. An item without `chainId` inherits the batch request's.

R27 (MUST, decision) Each ordinary request and response is one event; the
protocol MUST NOT split, compress, or reassemble an ordinary payload
implicitly; the `session_` prefix is reserved to this document.

R28 (MUST, security) In `active` or `reconnecting`, messages from unbound
senders are ignored; a malformed control from the bound peer closes the
session; application errors and transient publication failures do not.

R29 (MUST, wire) Lifecycle `idle → connecting → active ⇄ reconnecting →
closed`; `closed` is terminal; a replayed event from an earlier attempt or
epoch never creates or resumes a session.

R30 (MUST, wire) `session_reconnect {pubkey, relays?}` returns non-empty
`{relays}` equal to the responder's intersection with the proposed or current
set. The proposer keeps old and new subscriptions until a ping signed by the
new key returns `true`. Envelope, retention, invitation data, and selection
survive; state staged under the previous key is discarded.

R31 (MUST, decision) Reconnect is refused with `-32002` while work is pending.
When both peers propose at once, the lower previous transport key proceeds and
the other is refused with `-32002`.

R32 (MUST, wire) `session_close` is answered `true` before subscriptions are
released and pending work rejected. A peer completes local closure even when no
acknowledgement is observed within 5 seconds.

R33 (MUST, decision) No new error code is assigned. EIP-1474 already defines
`-32002` (resource unavailable), used here for reconnect refusal; the other
codes come from the cited EIPs, including `-32603` for an internal error.
Unselected → `4100`, unknown `session_*` → `4200`,
well-formed chain-target mismatch → `4901`, malformed parameters including a
malformed chain id → `-32602`, wallet denial → `4001`, disconnection → `4900`.

R34 (MUST, wire) Defaults: 65,536-byte signed `EVENT` frame; 32,768 content
characters; 32 outer tags; 256 pending requests per direction; 32 buffered
early requests; 32 batch items; 4,096-byte URI; 8 relays; 64 method hints;
30-second connect and request timeouts; 30-second pairing attempt covering
`Accept` publication and the confirmation ping; 5-second consumer confirmation
ping, reconnect handshake, and close handshake. A peer SHOULD use these
defaults, MAY apply smaller local bounds, and MUST apply any stricter
advertised relay limit.

R35 (MUST, security) Bound unconsumed invitations, retries, and overlapping
subscriptions; release overlap on success, close, or expiry. A
stored-retention subscription SHOULD request at most 100 stored events.

R36 (MUST, security) Relay authentication is per connection: no NIP-42
credential forwarding and no reuse of one session's auth identity for another
session's relay set.

R37 (MUST, decision) Effective chain is the request's `chainId`, else the
provider's `eth_chainId`, else the invitation chain, normalized to minimal
lowercase hex. A request override MUST NOT change provider state. A malformed
value returns `-32602`.

R38 (MUST, decision) `wallet_sendCalls` requires `chainId` equal to the
effective chain (missing or malformed → `-32602`, different valid value →
`4901`); `wallet_watchAsset` with `options.chainId` MUST equal it when present;
chain-changing methods keep their own target semantics.

R39 (MUST, wire) `session_event` is available only in `dapp` after selection;
params are exactly `{name, value}`; exactly `connect`, `disconnect`,
`chainChanged`, `accountsChanged`, `message` exist with fixed shapes;
`accountsChanged` carries at most 64 20-byte addresses; `chainChanged` and
`connect.chainId` are normalized hex; `disconnect` requires an integer `code`
and non-empty `message`; `message.type` is non-empty; anything else is a
malformed control.

R40 (MUST, decision) A `whisper` session carries no implicit Ethereum methods
and rejects `session_event` with `4200`.

## Exclusions

- Account authority, custody, approval policy, chain state.
- A registry or semantics for `eth_*` and `wallet_*`.
- Manifest retrieval, content addressing, signature verification.
- Relay discovery, payment, and selection policy beyond the intersection.
- Group or multi-peer sessions and role hierarchy.
- Persistence across restarts.
- Translation to NIP-46, WalletConnect, or NIP-47.
- Ordinary-request fragmentation and any payload/chunk control.
- Legacy `web3://` (pre-draft host alias, excluded from this ERC).

## Settled decisions

- D1 Pairing deadline: 30-second attempt covering `Accept` publication and the
  confirmation ping; 5 seconds for reconnect and close (matches code).
- D2 Malformed `chainId`: a decodable request with a malformed `chainId` returns
  `-32602`; the implementation closes on parse failure, recorded as a gap.
- D3 Fragmentation: excluded. Any explicit payload transfer needs separately
  selected controls in a separate document.
- D4 `web3://`: excluded from this ERC.
- D5 `origin` default applies only to non-ENS DNS names.
- D6 A wholly rejected batch returns `-32602`; the implementation's `-32603`
  is recorded as a gap.
