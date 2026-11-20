---
title: "Pairwise Sessions over Nostr Relays"
description: An encrypted bidirectional provider session between independent applications and wallets over Nostr relays.
author: contributors
discussions-to: https://ethereum-magicians.org/
status: Draft
type: Standards Track
category: ERC
created: 2026-11-13
requires: 155, 695, 747, 1193, 1474, 5792
---

## Abstract

This ERC defines a bidirectional encrypted JSON-RPC session between independent peers over Nostr relays. An invitation fixes an envelope and relay candidates; a one-time secret and confirmation bind the peers. The `dapp` profile carries Ethereum provider requests and events. The `whisper` profile carries application-defined methods. A session grants neither account access nor request approval.

## Motivation

[EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) defines the provider interface, while [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963) discovers providers in a page. Neither establishes a cross-device provider session between independent implementations. Such a session needs interoperable peer admission, directional method admission, and an account-approval boundary independent of transport selection.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174) when they appear in all capitals.

Nostr events and filters use [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md); relay information uses [NIP-11](https://github.com/nostr-protocol/nips/blob/master/11.md); expiration uses [NIP-40](https://github.com/nostr-protocol/nips/blob/master/40.md); relay authentication uses [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md); encryption uses [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) v2; wrapping uses [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md). Percent encoding follows [RFC 3986](https://www.rfc-editor.org/rfc/rfc3986), and origins follow [RFC 6454](https://www.rfc-editor.org/rfc/rfc6454). Lengths are UTF-8 bytes unless stated otherwise; timestamps are Unix seconds.

- **transport key** — ephemeral signing key pair for a peer.
- **secret** — one-time invitation admission value.
- **peer** — either endpoint of a session.
- **inviter** — peer issuing an invitation.
- **consumer** — peer accepting an invitation.
- **envelope** — invitation-fixed event shape.
- **retention** — stored-wrap lifetime in seconds.
- **relay intersection** — normalized relays shared by both peers.
- **`Hex64`** — 64 lowercase hexadecimal characters without a prefix.
- **`Address`** — 20-byte `0x`-prefixed Ethereum address.

### Invitation

An invitation has the form `dapp://<authority>[:<chain>][/]?<query>` or `whisper://<authority>[:<chain>][/]?<query>` with `connect=v1`. The scheme selects the profile, not a client/server role. The authority is a `Hex64` transport key, an `Address`, or a DNS or ENS name. Names are lowercase. The chain suffix is canonical decimal without leading zeroes and is omitted for chain `1`. Query pairs have no prescribed order.

| Field | Invitation rule |
|---|---|
| `connect` | Required singleton, exactly `v1`. |
| `role` | Required singleton label, 1..128 bytes. |
| `secret` | Required singleton `Hex64`. |
| `relays` | Required repeated field, 1..8 normalized distinct relay URLs. |
| `pubkey` | Required `Hex64` unless authority is a transport key; absent for key authority. |
| `origin` | Optional RFC 6454 origin; absent for key authority. Defaults to `https://<authority>` for non-ENS DNS authority. |
| `methods` | At most 64 distinct advisory method names, 1..128 bytes each. |
| `manifest` | Canonical `b`-prefixed CIDv1 dag-cbor sha2-256 or relative `./` path without `%`, `..`, `?`, `#`, backslash, leading `/`, or empty or `.` segments. |
| `expiry` | Optional canonical decimal timestamp strictly later than receipt time. |
| `envelope` | `nip59` or `nip44`; defaults to `nip59`. |
| `retention` | Canonical decimal `0..300`; defaults to `0` and is `0` for `nip44`. |

Relays MUST use `wss`, except loopback relays MAY use `ws`. Relay URLs MUST exclude credentials, query, and fragment. Relays MUST be normalized, sorted, and distinct; duplicates after normalization invalidate the invitation. An `origin` outside loopback MUST use `https`; loopback MAY use `http`. Origins MUST exclude credentials, query, fragment, and paths other than `/`.

A receiver MUST reject unknown or duplicate query names other than the repeated `relays` and `methods` fields, duplicate singleton fields, duplicate method hints, empty names or values, malformed percent encoding, fragments, paths other than `/`, non-`v1` `connect`, and URIs exceeding 4,096 bytes. An expired invitation MUST be rejected.

Each invitation MUST use a fresh transport key and secret. A claimed, abandoned, or superseded secret MUST NOT be reused. An inviter SHOULD set `expiry` within 600 seconds.

Authority, `origin`, `role`, `methods`, and `manifest` are peer claims, not identity or permission. A presentation MUST NOT show these claims as verified without a local binding. `methods` MUST NOT gate admission. The session MUST NOT fetch or verify `manifest` or use it for authorization.

### Envelope

`nip59` with retention `0` uses wrap kind `21059`; `nip59` with retention `1..300` uses wrap kind `1059`; `nip44` with retention `0` uses signed kind `24133`. Each peer MUST subscribe to exactly the selected kind filtered on its own `p` tag and MUST NOT send or accept another kind. Positive retention MUST be used only if every session relay advertises NIP-40 support; otherwise the attempt fails. NIP-44 is only the encryption layer: it defines no event kind, expiration, storage, or relay authorization. Stored delivery uses a NIP-59 `1059` wrap with NIP-40 expiration; NIP-42 governs authenticated relay access. The direct mode reuses NIP-46 kind `24133` and is real-time only (retention `0`).

The rumor inside the seal MUST be unsigned kind `24133`, have `pubkey` equal to the seal signer, and contain exactly one `expiration` tag with `created_at < expiration <= created_at + 600`. The sender transport key MUST sign the seal. The wrap MUST contain exactly one `p` tag. A stored wrap MUST contain exactly one `expiration` equal to rumor `created_at` plus retention and greater than wrap `created_at`; an ephemeral wrap MUST contain none. Send time is rumor `created_at`. Seal and wrap timestamps MUST fall in `[now - 173100, now + 300]`.

A direct kind `24133` event MUST be signed by the sender transport key, contain exactly one `p` tag and no `expiration`, and have `created_at` in `[now - 600, now + 300]`. Outer tags MUST contain at most 32 two-element entries and only the tags permitted for the selected shape.

A receiver MUST verify each signed layer before decrypting it. Before RPC handling it MUST discard without reply unexpected kinds, invalid or unknown outer tags, wrong recipients, expired rumors or wraps, invalid stored-wrap expiration relative to rumor `created_at`, and events outside the applicable timestamp window. Peer identity is the seal signer under `nip59` and event signer under `nip44`. After parse, subscription, or publication failure a peer MUST NOT retry, downgrade, or renegotiate with another envelope or retention.

### Establishment

The inviter MUST subscribe on invitation relays and await readiness before exposing the URI. The consumer MUST subscribe on the relay intersection and await readiness before sending `session_connect`. An empty consumer intersection MUST fail locally without sending. If an otherwise valid connect produces an empty inviter intersection, the inviter MUST consume the secret, return to `idle`, and send no reply.

`session_connect` parameters are the closed object `{version:"1", role, secret, envelope, retention, relays, origin?}`. `role` is the consumer's label. The inviter MUST silently discard a connect without changing state or consuming the secret if its sender is wrong, its members are invalid or unknown, or its version, secret, envelope, retention, role constraints, or invitation expiry fail validation. The first valid connect MUST atomically claim the secret. Every subsequent connect for that invitation, including an identical retry, MUST receive no reply and cause no state change.

The `Accept` result is the closed object `{version:"1", role, envelope, retention, relays}`. Its `role`, `envelope`, and `retention` MUST equal the invitation values; its relays MUST be a nonempty subset of the relay intersection. The consumer MUST reject a reply with a mismatched request id or sender, a differing field, or relays outside that intersection.

Only `session_ping` returning `true` from the bound peer activates the session. Before activation a peer MAY buffer up to 32 bound-key requests; it MUST replay buffered requests in receipt order and discard excess requests. No application request may be dispatched before activation. After activation the peers MUST retain only the intersection. Failure, rejection, timeout, or release at any establishment step MUST return the peer to `idle`, discard attempt state and buffered requests, rotate its transport key, and dispatch no application request.

### Requests and controls

A request has `{id, method, params?, chainId?, padding?}`; `params` is an array or object and `chainId` is a number or `0x`-prefixed hexadecimal value. A response has `{id, result, padding?}` or `{id, error:{code, message, data?}, padding?}`. IDs MUST be positive safe integers unique per direction. A response MUST contain exactly one of `result` and `error`. `padding` MUST contain at most 4,096 UTF-8 bytes and MUST be ignored for parsing, correlation, admission, and authorization.

Inbound requests MUST be deduplicated by `(sender, id)` for at least 900 seconds in a bounded table; duplicate delivery MUST NOT execute twice. A response with no pending request from the bound peer MUST close the session, except a duplicate response for an already completed request id, which MUST be ignored.

`session_connect`, `session_capabilities`, `session_select`, `session_ping`, and `session_close` require no prior selection. All other `session_*` controls are optional, MUST be listed by `session_capabilities` when supported, and MUST be selected by the receiver for that direction before use. Application methods start unselected. Unknown members MUST reject a control.

| Control | Closed parameters → result |
|---|---|
| `session_connect` | `{version, role, secret, envelope, retention, relays, origin?}` → `Accept` |
| `session_capabilities` | `{}` → `{methods}` |
| `session_select` | `{methods}` → `{methods}` |
| `session_ping` | `{}` → `true` |
| `session_close` | `{}` → `true` |
| `session_batch` | `{requests}` → `{results}` |
| `session_reconnect` | `{pubkey, relays?}` → `{relays}` |
| `session_event` | `{name, value}` → `true` |

`session_select` MUST replace the receiver's inbound method set with the sorted supported subset and return that subset. The requester MUST adopt exactly the returned list. Repeated selection MUST replace rather than union sets. Selection is directional transport admission and MUST NOT be treated as account access, permission, or approval.

`session_batch` MUST contain 1..32 items, execute them in order without atomicity, and return exactly one `{id, result}` or `{id, error}` per item. The entire batch MUST be rejected if any item is malformed, duplicated, unselected, a control, `wallet_sendCalls`, or an account-access, subscription, permission, or chain-change method. An item without `chainId` inherits the batch request's `chainId`.

Each ordinary request and response MUST occupy one event. The protocol MUST NOT implicitly split, compress, or reassemble ordinary payloads. The `session_` prefix is reserved to this ERC.

### State changes

States are `idle → connecting → active ⇄ reconnecting → closed`. `closed` is terminal. An event from an earlier attempt or epoch MUST NOT create or resume a session. In `active` and `reconnecting`, messages from unbound senders MUST be ignored. A malformed control from the bound peer MUST close the session; application errors and transient publication failures MUST NOT.

`session_reconnect {pubkey, relays?}` MUST return a nonempty `{relays}` equal to the responder's intersection with the proposed or current relay set. A reconnect MUST rotate the transport key; peers without rotation support MUST NOT offer this optional control. The proposer MUST retain old and new subscriptions until a ping signed by the new key returns `true`. Envelope, retention, invitation data, and selections MUST survive. State staged under the previous key MUST be discarded.

Reconnect MUST be refused while work is pending. With simultaneous proposals, the lower previous transport key proceeds and the other proposal is refused. `session_close` MUST return `true` before subscriptions are released and pending work rejected. Local closure MUST complete when no acknowledgement arrives within 5 seconds.

### Errors and limits

No new error code is assigned. [EIP-1474](https://eips.ethereum.org/EIPS/eip-1474) defines `-32002` as resource unavailable; this ERC uses it for reconnect refusal. This ERC assigns `4901` to a valid chain-target mismatch; EIP-1193 otherwise defines it for chain disconnection.

| Condition | Code |
|---|---|
| Wallet denial | `4001` |
| Unselected application method or optional control | `4100` |
| Unknown `session_*` control; `session_event` in `whisper` | `4200` |
| Disconnection | `4900` |
| Valid chain-target mismatch | `4901` |
| Malformed parameters or wholly rejected batch | `-32602` |
| Internal error | `-32603` |
| Reconnect refused for pending work, empty relay intersection, or simultaneous-proposal tie-break | `-32002` |

A peer SHOULD use default limits of 65,536 bytes per signed `EVENT` frame, 32,768 content characters, 32 outer tags, 256 pending requests per direction, 32 buffered early requests, 32 batch items, 4,096 invitation bytes, eight relays, and 64 method hints. A peer MAY apply smaller local resource limits and MUST apply stricter advertised relay limits. Connect and ordinary request timeouts default to 30 seconds. The pairing attempt defaults to 30 seconds including `Accept` publication and confirmation ping; consumer confirmation defaults to 5 seconds. Reconnect and close handshakes default to 5 seconds.

Peers MUST bound unconsumed invitations, retries, and overlapping subscriptions and MUST release overlap on success, close, or expiry. A stored-retention subscription SHOULD request no more than 100 stored events. Relay authentication is per connection: a peer MUST NOT forward NIP-42 credentials or reuse one session's authentication identity for another session's relay set.

### EVM profile

The `dapp` profile implementation resolves the effective chain from the request's `chainId`, then its provider's [EIP-695](https://eips.ethereum.org/EIPS/eip-695) `eth_chainId`, then the invitation chain. It MUST normalize the result to minimal lowercase hexadecimal. A request override MUST NOT change provider state. A malformed chain id MUST return `-32602`.

For [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) `wallet_sendCalls`, `chainId` MUST equal the effective chain; missing or malformed values return `-32602`, and different valid values return `4901`. For [EIP-747](https://eips.ethereum.org/EIPS/eip-747) `wallet_watchAsset`, `options.chainId` MUST equal the effective chain when present. Chain-changing methods retain their own target semantics.

`session_event` is available only under `dapp` after selection. Parameters MUST be exactly `{name, value}`. The permitted `name` and `value` pairs are `connect` with `{chainId}`, `disconnect` with `{code, message, data?}`, `chainChanged` with a chain id, `accountsChanged` with an array of up to 64 `Address` values, and `message` with `{type, data}`. The `connect.chainId` and `chainChanged` values MUST be normalized hexadecimal. `disconnect.code` MUST be an integer and `disconnect.message` nonempty. `message.type` MUST be nonempty. Unknown names, members, or invalid shapes are malformed controls. `whisper` carries no implicit Ethereum methods and rejects `session_event` with `4200`.

## Rationale

Negotiating the envelope after invitation was rejected because the recipient must select a subscription before receiving the first event. Unilateral relay selection was rejected in favor of intersection so neither peer can impose an unnamed relay. A symmetric method set was rejected because each peer controls admission in its receiving direction. Using the secret as the transport key was rejected because event signing would expose the admission value to relays. Retaining a transport key across reconnects was rejected because rotation separates epochs. Silent envelope fallback was rejected because peers must agree on the subscribed kind.

## Backwards Compatibility

This ERC adds `dapp://` and `whisper://` invitations with `connect=v1`; existing provider and relay APIs remain unchanged. Later invitation versions use another `connect` value.

## Test Cases

- Given a valid `session_connect` with a relay intersection of zero, the inviter consumes the secret and emits no `Accept`; given invalid connect parameters, it leaves the secret unclaimed and emits no reply.
- Given a stored wrap whose `expiration` does not equal rumor `created_at + retention`, the receiver discards it before RPC dispatch, even if the wrap has not expired.
- Given selection of `eth_call` followed by selection of only `personal_sign`, the receiver admits `personal_sign` and returns `4100` for `eth_call`.
- Given an application request before the bound-peer confirmation ping returns `true`, the receiver dispatches no application handler; it dispatches buffered requests in receipt order only after activation.

## Security Considerations

### Invitation disclosure

An attacker holding an invitation can claim its secret before the intended consumer. Expiry and atomic one-time claim limit the attack window; neither makes a published URI confidential. A relay receiving the URI learns its secret and relay set.

### Peer claims

An attacker with an invitation and transport key can establish a session without proving the advertised application identity. Local bindings, not URI fields or method selection, protect the identity presented to the wallet.

### Relay visibility

A relay observes the recipient, event kind, size, timing, and connection. The direct kind `24133` mode additionally exposes the sender key. NIP-42 authentication can identify the relay connection; padding does not conceal session existence.

### Replay and resources

An attacker can replay stored events or consume pairing and reconnect resources. Sender-bound deduplication and bounded state limit repeated execution and exhaustion. Unexpected response IDs other than completed duplicates, and malformed bound-peer controls, close an inconsistent session.

### Authorization

A selected method permits transport dispatch, not account authorization. A wallet independently determines account access and approvals. A compromised transport key does not grant the peer authority to widen the receiver's selection.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
