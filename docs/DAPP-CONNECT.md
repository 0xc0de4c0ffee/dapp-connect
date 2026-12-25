---
title: "Pairwise Sessions over Nostr Relays"
description: Connects Ethereum applications and wallets through pairwise relay sessions.
author: contributors
discussions-to: https://ethereum-magicians.org/
status: Draft
type: Standards Track
category: ERC
created: 2026-11-13
requires: 155, 695, 747, 1193, 1474, 5792
---

## Abstract

This ERC defines how an application and wallet establish a pairwise,
encrypted provider session over Nostr relays. An invitation identifies the
recipient and candidate relays; both peers agree on a relay set and select
methods independently. The same session carries large requests and responses;
the `whisper` profile carries application-defined methods without a provider.
Pairing grants no account access or signing approval.

## Motivation

[EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) defines the provider
interface, not how an application on another device reaches a wallet.
Neither peer should have to accept the other's relay list or method
permissions. This ERC defines their shared route and directional method
admission while leaving account custody and approvals with the wallet.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are
interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119)
and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

Lengths are UTF-8 bytes; timestamps are Unix seconds. `Hex64` is exactly 64
lowercase hex digits and `Address` is a 20-byte `0x` address.

A *transport key* is an ephemeral pairwise public key, never an account key.
A *closed* object rejects unknown members and mismatched fixed values. A
*bound sender* is authenticated by the direct event or NIP-59 seal signature,
not the gift-wrap signature. Relay URLs use WHATWG serialization with
collapsed path slashes and no non-root trailing slash.

### Invitation

An invitation is `<scheme>://<authority>[:<chain>][/]?<query>`. `scheme` is
`dapp` for an Ethereum provider or `whisper` for application-defined RPC.
`authority` is a transport `Hex64` key, an `Address`, or a lowercase DNS/ENS
name; `chain` is a positive canonical decimal ID, omitted for chain 1. The query
MUST contain exactly one `connect`. Its value is `v1` or `v1:<cid>`, where
`<cid>` is a canonical `b`-prefixed CIDv1 `dag-cbor` `sha2-256` envelope CID.
The inline form is optional; an emitter MAY instead use `connect=v1` with
`manifest=<cid>`. The two forms are equivalent and MUST NOT both appear.

The scheme fixes the profile, including reverse invitations. `whisper` is
unrelated to EIP-627.

```typescript
type InviteQuery = {
  connect: 'v1' | `v1:${string}`;
  role: string;
  secret: Hex64;
  relays: string[];          // repeated pairs
  pubkey?: Hex64;
  origin?: string;
  methods?: string[];        // repeated pairs
  manifest?: string;         // absent with an inline connect CID
  expiry?: number;
  envelope?: 'nip59' | 'nip44';
  retention?: number;
};
```

Only `relays` and `methods` repeat. Query order is arbitrary; values decode
once per RFC 3986. Comma- and semicolon-separated text is not split into a list.

`role` is an application label of 1..128 bytes, not transport authority.
`secret` MUST be fresh per invitation; a claimed, abandoned, or superseded value
MUST NOT be reused. `relays` holds 1..8 normalized, sorted, distinct URLs:
`wss`, loopback `ws`, or a v3 `.onion` host; clearnet `ws` and URLs with
credentials, query, or fragment are invalid. Unreachable relays do not
trigger fallback.
`pubkey` is REQUIRED unless the authority is a key, and both `pubkey` and
`origin` MUST be absent for a key authority.

`origin` is an RFC 6454 origin using HTTPS, or HTTP on loopback, with no
credentials, query, fragment, or path other than `/`; it defaults to
`https://<authority>` for a non-ENS DNS authority. `manifest` is a canonical
`b`-prefixed CIDv1 `dag-cbor` `sha2-256` CID, or a `./` path resolved against
`origin` and invalid when `origin` is absent. It MUST be absent with an
inline CID. The session MUST NOT fetch, verify, or authorize on `manifest`.

`methods` holds at most 64 distinct advisory names of 1..128 bytes; it is a hint,
not admission. `expiry` is a canonical decimal timestamp later than receipt.
`envelope` defaults to `nip59`. `retention` is a canonical decimal 0..300,
defaults to `0`, and MUST be `0` for `nip44`.

The parser MUST reject a fragment, a path other than `/`, a non-`v1` connect, an
expired invitation, a URI over 4,096 bytes, malformed escapes, unknown fields,
duplicate singletons, and empty names or values.

### Envelope

The *envelope* is the selected wrap-kind and retention profile. The invitation
selects exactly one row, and peers MUST subscribe, send, and accept only
that kind, using `#p` for their own transport key (NIP-01). Positive retention
requires every relay to advertise NIP-40 via NIP-11.

| Envelope | Retention | Event kind |
|---|---:|---|
| `nip59` | `0` | ephemeral wrap `21059` |
| `nip59` | `1..300` | stored wrap `1059` |
| `nip44` | `0` | direct signed event `24133` |

Encryption is [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md)
(secp256k1 ECDH/HKDF-SHA-256, ChaCha20, HMAC-SHA-256). Direct `24133`
authenticates the sender in its event signature; for
[NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md), the
seal signer authenticates the sender and the outer wrap signer is disposable.
No fallback or compression exists.

For `nip59`, the rumor is kind `24133` with the seal signer's `pubkey`, exactly
one `expiration` tag where `created_at < expiration <= created_at + 600`, and
the sender's transport key signs the seal. Each wrap has exactly one recipient
`p` tag. A stored wrap has exactly one `expiration` equal to
`rumor.created_at + retention` and later than `wrap.created_at`; an ephemeral
wrap has none. Seal and wrap `created_at` MUST lie in `[now - 173100, now + 300]`.

For `nip44`, the transport key signs a kind `24133` event with exactly one `p`
tag and no `expiration`, and `created_at` MUST lie in `[now - 600, now + 300]`.

Verify signed layers before decrypting; silently discard wrong kind, sender,
recipient, tag shape, expiry, or timestamp. Failure MUST NOT change envelope,
retention, or profile.

### Handshake

An *inviter* issues the URI; a *consumer* accepts it. Both have equal
request rights. The *intersection* is their shared normalized relay set;
*readiness* is initial subscription replay on every agreed relay without
failure; a NIP-67 `auth` EOSE hint or a NIP-42 `auth-required:`/`restricted:`
CLOSED read failure is not admission. An initial `auth-required:` close MAY be
retried after a successful NIP-42 AUTH.

The inviter MUST reach readiness before exposing the URI. The consumer MUST
reach readiness on the intersection before sending `session_connect`. An empty
consumer intersection fails locally without sending. An otherwise valid connect
with an empty inviter intersection consumes the secret, returns the inviter to
`idle` (the initial state), and receives no reply.

```typescript
type Connect = {
  version: '1';
  role: string;
  secret: Hex64;
  envelope: 'nip59' | 'nip44';
  retention: number;
  relays: string[];
  methods: string[];
  origin?: string;
};

type Accept = {
  version: '1';
  role: string;
  envelope: 'nip59' | 'nip44';
  retention: number;
  relays: string[];
  methods: string[];
};
```

`Connect` and `Accept` are closed objects. `methods` is each peer's sorted,
distinct support, including the required chunk controls and supported optional
`session_*` controls; it may contain no application methods.

The inviter MUST silently discard a connect with a wrong sender, an unknown or
invalid member, or a failing version, secret, envelope, retention, role, or
methods check; that claims no secret and changes no state. The first valid
connect atomically claims the secret; every later connect, including an
identical retry, gets no reply and changes no state.

`Accept.role`, `Accept.envelope`, and `Accept.retention` MUST match the
invitation, and `Accept.relays` MUST be a nonempty subset of the intersection.
The consumer MUST reject a mismatched sender or id, any other mismatched field, a
malformed `methods` list, or relays outside the intersection.

A peer moves `idle → connecting → active`. The consumer then sends
`session_capabilities` with empty params, and the inviter MUST reply with a
closed `{ methods }` equal to the published `Accept.methods` snapshot even if its
support changed. The inviter activates only after publishing that reply; the
consumer only after a matching closed reply. A mismatched, malformed, or missing
confirmation fails the attempt.

Before activation a peer MAY buffer at most 32 requests from the bound key,
discard the rest, and replay survivors in receipt order on activation. No
application request may dispatch earlier.

Unless the session was closed, a failure, rejection, timeout, or release during
pairing returns the peer to `idle`, discards attempt state and buffers, rotates
its transport key, and dispatches nothing. A locally closed session stays
closed.

After activation the state is `active ⇄ reconnecting → closed`, and `closed` is
terminal. Events from an earlier attempt, including before a key rotation, MUST
NOT create or resume a session, and messages from unbound senders MUST be
ignored. A malformed control from the bound peer MUST close the session,
except `session_batch`, `session_chunk`, and `session_chunk_ready` validation
failures and malformed request `chainId`, which return `-32602` without
executing or closing.
An invalid chunked response fails its pending call locally without closing
the session. Application and transient publication failures also leave it open.

`session_reconnect` MUST return a nonempty set equal to the responder's
intersection with the proposed or current relays, and MUST rotate the transport
key: the proposal's `pubkey` becomes the new key once the new-key ping
succeeds. A peer without rotation support MUST NOT offer it. The proposer keeps old
and new subscriptions until a ping signed by the new key returns `true`; the
envelope, retention, invitation data, and selections survive, while state staged
under the old key is discarded. Reconnect MUST be refused while work is pending.
With simultaneous proposals, the peer with the lower previous key proceeds.

`session_close` MUST return `true` before releasing subscriptions and rejecting
pending work. A local close releases and rejects on acknowledgement or after a
bounded local timeout.

### Requests and controls

```typescript
type Request = {
  id: number;
  method: string;
  params?: unknown[] | Record<string, unknown>;
  chainId?: number | `0x${string}`;
  padding?: string;
};

type Response =
  | { id: number; result: unknown; padding?: string }
  | { id: number; error: { code: number; message: string; data?: unknown }; padding?: string }
  | { id: number; chunks: ChunkRef; padding?: string };

// Params of base controls are closed; every control has a correlated response.
type EmptyParams = Record<string, never>;
type ProviderEvent = {
  name: 'connect' | 'disconnect' | 'chainChanged' | 'accountsChanged' | 'message';
  value: unknown; // corresponding EIP-1193 event argument
};

type Controls = {
  session_connect: [Connect, Accept];
  session_capabilities: [EmptyParams, { methods: string[] }];
  session_select: [{ methods: string[] }, { methods: string[] }];
  session_ping: [EmptyParams, true];
  session_close: [EmptyParams, true];
  session_batch: [{ requests: Request[] }, { results: Response[] }];
  session_reconnect: [{ pubkey: Hex64; relays?: string[] }, { relays: string[] }];
  session_event: [ProviderEvent, true];
  session_chunk: [ChunkRef, unknown]; // enclosed application call's result
  session_chunk_ready: [{ direction: 'request' | 'response'; id: number; sha256: Hex64 }, true];
};
```

`id` values are positive safe integers, unique per direction. A response carries
exactly one of `result`, `error`, or `chunks`; the `chunks` variant is valid
only when the peer selected `session_chunk` in that sending direction.
`padding` is an opaque string of at most
4,096 UTF-8 bytes and MUST be ignored for parsing, correlation, admission, and
authorization.

Inbound requests MUST be deduplicated by `(sender, id)` for at least 900 seconds
in a bounded table, and no request may execute twice. A response with no pending
request from the bound peer MUST close the session, except a duplicate for a
completed id or an unmatched chunk response descriptor, which are ignored.

`session_connect`, `session_capabilities`, `session_select`, `session_ping`, and
`session_close` need no selection. `session_chunk` and
`session_chunk_ready` are required session capabilities: advertise both and
select them together with application methods. Other `session_*` controls
are optional and require advertisement and directional selection. Application
methods start unselected. Unknown members reject a control; the `session_`
prefix is reserved to this ERC.

`session_select` MUST replace the receiver's inbound set with the sorted
supported subset of the offer, and the requester adopts the reply exactly.
Selection replaces, never unions, and an unsupported method MUST NOT enter. It
is directional transport admission, independent in each direction, never account
access or approval; a peer MUST NOT infer its inbound selection from an outbound
result. A `session_capabilities` result lists support, not grants.

`session_ping` confirms liveness or reconnect, not initial pairing.
Active `session_capabilities` reflects current support.

`session_batch` holds 1..32 items, runs them in order without atomicity, and
returns exactly one result or error per item. It is wholly rejected with
`-32602`, dispatching nothing and closing nothing, when any item is malformed,
duplicated, unselected, a control, `wallet_sendCalls`, or an account-access
(`eth_requestAccounts`), subscription (`eth_subscribe`/`eth_unsubscribe`),
permission (`wallet_*Permissions`), or chain-change
(`wallet_addEthereumChain`/`wallet_switchEthereumChain`) method. An item without
`chainId` inherits the batch's. `session_batch` and its item responses occupy
one event; the batch cannot contain or return a chunk descriptor. Requests
never fragment implicitly. A response that cannot fit one event is chunked
even for a non-chunked request.
Nothing is compressed.

### Chunked requests and responses

`session_chunk` and `session_chunk_ready` are required `connect=v1`
capabilities, selected together with application methods; neither grants
application permission. A peer lacking event preparation, authenticated
outer IDs, relay sizing, or subscription readiness MUST NOT pair.

```typescript
type ChunkRef = {
  events: Hex64[]; // ordered signed outer Nostr event IDs
  totalBytes: number;
  sha256: Hex64;
  timeoutMs: number; // 1..120000
};
```

The header is either a `session_chunk` request with `ChunkRef` params or a
`{id, chunks: ChunkRef}` response; `id` remains the original application
request ID. The body is UTF-8 JSON: closed `{method, params?, chainId?}` for
a request, closed `{result}` or `{error}` for a response, without `id`.
Split the body into nonempty byte parts. Each part is plaintext
`chunk:v1:<index>:<base64url>` in a separately encrypted event using the
session envelope. `events` lists those pre-signed outer IDs in order; no
transfer metadata appears in public tags.

After accepting the header, the receiver readies its agreed-relay watch and
sends `session_chunk_ready` with `{direction, id, sha256}` in the opposite
direction (`direction` names the header). Only a matching ready control
receives `true` and permits publication of the prepared events. Otherwise
it receives `-32602`; the sender publishes no chunks. Ready is not an
acknowledgement of receipt or execution.

`events` has 1..256 distinct lowercase 64-hex IDs, `totalBytes` is
1..4 MiB, `sha256` is lowercase 64-hex, and `timeoutMs` is 1..120000 from
header send/receipt. Readiness waits at most 20 seconds. Size the header
and each encrypted chunk for the strictest NIP-11 limits in the agreed
intersection; reduce chunk size for mid-range relays. If either cannot fit,
fail locally without publishing chunks or silently changing the relay set.

Verify each event against the accepted outer ID, session peer, envelope,
recipient, kind, and expiry; reassemble in index order, check exact length
and SHA-256, then parse strict UTF-8 JSON. `session_*` methods cannot be
enclosed. Recheck selection before executing a request. A response
descriptor MUST match a pending call from the bound sender and reserves
that ID; competing or late responses cannot complete it.

Do not cache unlisted events or parse chunk plaintext as JSON-RPC.
Stored `1059` receivers SHOULD make one bounded `ids` lookup at deadline;
`21059` and `24133` wait live only. Invalid reassembled request JSON returns
`-32602`; a missing or invalid chunk returns `-32603` for a request or
rejects a pending response locally,
without partial execution. A late reply cannot complete the released ID;
uncertain results MUST NOT be retried under a new ID.

At most four transfers and 4 MiB of chunk bytes are pending per session.
Reject over-capacity headers before ready; clear staging on failure, close,
or reconnect. The session key epoch and original `(sender, id)` deduplication
apply to the entire transfer.

### EVM provider profile

Under `dapp`, the effective chain is request `chainId`, else
[`eth_chainId`](https://eips.ethereum.org/EIPS/eip-695), else the invitation
chain, normalized to minimal lowercase hex. An override does not change
provider state. A missing, malformed, or conflicting
`wallet_sendCalls.chainId`, or a malformed or conflicting
`wallet_watchAsset.options.chainId`, returns `-32602`. Otherwise their
semantics remain
[EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) and
[EIP-747](https://eips.ethereum.org/EIPS/eip-747).

`session_event` carries a closed `{name, value}` object with `name` one of
`connect`, `disconnect`, `chainChanged`, `accountsChanged`, or `message`.
`value` has the corresponding [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193#events)
event argument shape; chain IDs are normalized, `accountsChanged` has at
most 64 addresses, and `disconnect.message` and `message.type` are nonempty.
It returns `true`. `whisper` has no provider events and returns `4200`.

### Errors

Other errors follow [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193#rpc-errors)
and [EIP-1474](https://eips.ethereum.org/EIPS/eip-1474#error-codes);
`4901` applies only when connected to another chain.

| Condition | Code |
|---|---:|
| Unselected application method or optional control | `4100` |
| Unknown `session_*`; `session_event` under `whisper` | `4200` |
| Conflicting method-chain parameters | `-32602` |
| Effective chain unavailable, connected elsewhere | `4901` |
| Wholly rejected `session_batch` | `-32602` |
| Invalid chunk header or reassembled JSON | `-32602` |
| Chunk transfer timeout, capacity, or chunk validation failure | `-32603` |
| Reconnect refusal or empty relay intersection | `-32002` |

## Relationship to Nostr Connect

Dapp Connect is conceptually based on [Nostr Connect (NIP-46)](https://github.com/nostr-protocol/nips/blob/master/46.md):
both are pairwise Nostr sessions using NIP-44 v2 over signed events and one
recipient `p` tag. Direct mode deliberately reuses NIP-46 kind `24133` as the
carrier, while the `dapp` profile carries Ethereum provider requests and
events and `whisper` carries application-defined methods.

It is a distinct wire profile, not a NIP-46 extension or translation:
invitations use `dapp://`/`whisper://`, requests use positive integer IDs and
`session_*` controls, pairing performs readiness and capabilities confirmation,
methods are directionally selected, and NIP-59 `21059`/`1059` retention,
chunking, and key-rotating reconnect are defined here. Standard
`bunker://`/`nostrconnect://` remain NIP-46 and are never interpreted as
Dapp Connect invitations. The SDK's `DappConnect`/`DappConnectWallet` classes
are the standard NIP-46 + EVM method profile; `ErcXDappConnect` /
`ErcXDappConnectWallet` compose this `connect=v1` profile. [Protocol
overview](PROTOCOL.md) records the full specification and code comparison.

## Rationale

Relay intersection prevents unilateral relay additions. Signed outer IDs
avoid per-chunk control messages.

## Backwards Compatibility

This protocol does not interpret NIP-46 invitations or any other scheme. There
is no legacy profile or fallback.

## Test Cases

The [signed wire specimens](raw/README.md) cover each envelope and chunk
kind. Conformance tests MUST also reject duplicate URI fields, mixed
envelope/retention combinations, replayed secrets, empty relay
intersections, unselected methods, invalid chunk digests, missing
chunks, per-relay NIP-67 auth hints, and NIP-42 read failures without falling
back or partially executing a request. Local
specimens do not prove peer delivery.

## Security Considerations

### Invitation interception

An invitation is a bearer capability: disclosure lets another peer claim its
secret. Expiry and the atomic claim limit replay, not interception. Unbound URI
metadata can impersonate an application; a verified identity requires a
trusted local binding.

### Relay observation and key compromise

Relays observe recipient, kind, size, timing, and connection; direct `24133`
also reveals the sender key, and padding does not hide the session. A
compromised transport key requires abandoning the session and pairing again with
fresh keys; in-session rotation does not restore trust.

### Chunk replay and resource exhaustion

Unsolicited wraps can consume verification and decryption work before their
contents are known. Header-first readiness limits staging, not network-level
denial of service; clients SHOULD bound inbound size and processing rate.
NIP-59's public recipient tag and NIP-40 expiry do not provide anonymity
or secure deletion.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
