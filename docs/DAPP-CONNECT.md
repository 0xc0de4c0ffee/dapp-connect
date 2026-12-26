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

This ERC defines a pairwise, end-to-end encrypted provider session between an
application and a wallet over Nostr relays. An invitation identifies the
transport key, relays, envelope, and application profile. Peers confirm a
shared relay set and capabilities before exchanging requests, and admit
methods independently in each direction. Account custody, permissions, and
approval remain wallet-owned.

## Motivation

[EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) defines the provider
interface but not how a separate application reaches a wallet. Applications
and wallets also need independent control over relay selection, supported
methods, payload size, and session recovery. This ERC defines that transport
and admission boundary without embedding account custody or approval policy.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" are
interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119)
and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

Lengths are UTF-8 bytes; timestamps are Unix seconds. `Hex64` is 64 lowercase
hexadecimal digits. `Address` is a 20-byte `0x` address. A *transport key* is
an ephemeral pairwise public key. A *closed* object rejects unknown members.
A *bound sender* is authenticated by the direct event or NIP-59 seal signature.

### Invitation

An invitation has the form `<scheme>://<authority>[:<chain>][/]?<query>`.
`scheme` is `dapp` for an Ethereum provider or `whisper` for application RPC.
`whisper` is unrelated to EIP-627. `authority` is a transport `Hex64` key, an
`Address`, or a lowercase DNS name, including ENS names and the `.wei` and
`.gwei` application name conventions. `chain` is a positive canonical decimal
chain ID; omission means chain `1`.

The query contains exactly one `connect` parameter. Its value is `v1` or
`v1:<cid>`, where `<cid>` is a canonical base32 CIDv1 `dag-cbor` `sha2-256`
envelope CID. An emitter MAY use `manifest=<cid>` with `connect=v1` instead;
both forms MUST NOT appear together.

```typescript
type PqSuite = 'ml-kem-768' | 'ml-kem-1024';

type InviteQuery = {
  connect: 'v1' | `v1:${string}`;
  role: string;
  secret: Hex64;
  relays: string[];
  pubkey?: Hex64;
  origin?: string;
  methods?: string[];
  manifest?: string;
  expiry?: number;
  envelope?: 'nip59' | 'nip44';
  retention?: number;
  pq?: PqSuite[];
  pqk?: string;
};
```

Only `relays`, `methods`, and `pq` MAY repeat. Query order is insignificant and
each value is percent-decoded once. Comma- and semicolon-separated text is not a
list separator.

- `role` is an application label of 1..128 bytes. It does not authenticate the
  peer.
- `secret` is a fresh 32-byte hexadecimal value. A claimed, expired, or
  superseded secret MUST NOT be reused.
- `relays` contains 1..8 normalized, sorted, distinct URLs using `wss`,
  loopback `ws`, or a version-3 `.onion` host. URLs with credentials, queries,
  or fragments are invalid.
- `pubkey` is REQUIRED for an address or name authority. Both `pubkey` and
  `origin` MUST be absent for a transport-key authority.
- `origin` is an RFC 6454 origin using HTTPS, or loopback HTTP, with no
  credentials, query, fragment, or non-root path. For a DNS authority without
  an ENS-style suffix, it defaults to `https://<authority>`. Names ending in
  `.eth`, `.wei`, or `.gwei` have no implicit origin.
- `manifest` is a canonical base32 CIDv1 `dag-cbor` CID or a bounded `./`
  relative path. A relative path requires a resolved `origin`. The value is
  display and retrieval context and MUST NOT be fetched or treated as authority
  during session setup.
- `methods` contains at most 64 distinct advisory names of 1..128 bytes.
- `expiry` is a canonical decimal Unix timestamp later than receipt.
- `envelope` defaults to `nip59`; `retention` defaults to `0` and MUST be `0`
  for `nip44`.
- `pubkey` / key `authority` is either **32 bytes (64 lowercase hex)** for
  classical NIP-59 (`k1_32B`) or **64 bytes (128 lowercase hex)** for hybrid PQ
  (`k1_32B ‖ pq_root_32B`). Each suite leaf is
  `SHA3-256(0x00 ‖ "ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek)`; for multiple ordered
  `pq=` suites, `pq_root_32B` is the binary Merkle root (`SHA3-256(0x01 ‖ left ‖ right)`
  with odd-tail promotion, RFC 6962 style), and `Accept` reveals `ek` for the
  chosen suite alongside an `O(log2 N)` `proof` array of 64-hex sibling hashes
  so the responder verifies the exact URI commitment while keeping full
  multi-suite algorithm agility. For a single suite, `pq_root_32B` equals the
  leaf digest directly and `proof` is omitted. A 64-byte hybrid key MUST appear
  with `pq=` and MUST NOT be combined with `pqk=`.
- `pq` is an OPTIONAL ordered list of distinct PQ KEM suites (`ml-kem-768`,
  `ml-kem-1024`) repeated as separate `pq=` query parameters (`ml-kem-512` is
  excluded per NIST/NCSC/TLS Category 3 baseline guidance). When `pq` is
  present, `envelope` MUST be `nip59` (direct `nip44` kind `24133` is rejected
  for PQ sessions), and peers with `pqPolicy: 'required'` MUST fail closed
  without silent downgrade to classical-only encryption.
- `pqk` is an OPTIONAL 43-character unpadded base64url 32-byte key commitment
  `SHA3-256(0x00 ‖ "ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek)` when not using the
  64-byte hybrid key encoding. `pqk` MUST NOT appear without `pq`.

The parser MUST reject fragments, non-root paths, unknown parameters, duplicate
singleton parameters, empty values, malformed escapes, expired invitations,
and URIs exceeding 4,096 bytes.

### Envelope

The invitation selects one envelope profile. Peers MUST subscribe, publish,
and receive only that profile, filtering on their transport key with a single
`p` tag.

| Envelope | Retention | Event kind |
|---|---:|---|
| `nip59` | `0` | ephemeral wrap `21059` |
| `nip59` | `1..300` | stored wrap `1059` |
| `nip44` | `0` | direct signed event `24133` |

Peers subscribe to every admitted relay. Each event is published to one
admitted relay at a time; senders rotate relays across events, fail over to
another admitted relay when a publish is rejected, and cool down rejected
relays before retrying them. Delivery through any admitted relay is sufficient.

Encryption is [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md).
Direct kind `24133` authenticates the sender through the event signature. For
[NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md), the seal
signer authenticates the sender and the outer wrap key is disposable. Positive
`retention` requires NIP-40 support advertised through NIP-11 by every relay.

For `nip59`, the rumor is kind `24133`, carries the seal signer's `pubkey`,
contains exactly one `expiration` tag with
`created_at < expiration <= created_at + 600`, and is signed by the sender's
transport key in the seal. Each wrap has one recipient `p` tag. A stored wrap
has one `expiration` equal to `rumor.created_at + retention` and later than
`wrap.created_at`; an ephemeral wrap has none. Seal and wrap `created_at`
values MUST lie in `[now - 173100, now + 300]`. Ephemeral `21059` wraps SHOULD
use a recent timestamp (within 60 seconds) to satisfy relay ephemeral-event
lifetime policies; only the seal timestamp needs full past randomization.

For `nip44`, the transport key signs a kind `24133` event with one `p` tag, no
`expiration` tag, and `created_at` in `[now - 600, now + 300]`.

Signed layers MUST be verified before decryption. Invalid kind, sender,
recipient, tag shape, expiry, or timestamp values are discarded without changing
the active profile.

### Handshake

An *inviter* issues the URI and a *consumer* accepts it. Both peers have equal
request rights. The relay *intersection* is the shared normalized relay set.
A relay is *admitted* when its initial subscription reaches EOSE without a read
failure. NIP-67 `auth` hints and NIP-42 `auth-required:` or `restricted:` read
failures do not admit a relay; an initial `auth-required:` close MAY be retried
after NIP-42 authentication. A later CLOSED or read failure revokes that relay's
admission. *Readiness* requires at least one admitted relay after all attempted
relays reach EOSE or fail; readiness fails when none is admitted.

The inviter MUST reach readiness before exposing the URI and MUST advertise only
its admitted relays. The consumer MUST subscribe to the invitation intersection,
reach readiness, and send only its admitted relays in `Connect.relays`. An empty
consumer intersection or admission fails locally without sending. The inviter
intersects its local admitted relays with `Connect.relays`. A valid connect
with an empty inviter intersection consumes the secret and returns the inviter
to `idle` without a reply.

```typescript
type PqOffer = { suite: PqSuite; ek: string };
type PqReply = { suite: PqSuite; ct: string };

type Connect = {
  version: '1';
  role: string;
  secret: Hex64;
  envelope: 'nip59' | 'nip44';
  retention: number;
  relays: string[];
  methods: string[];
  origin?: string;
  pq?: PqOffer;
};

type Accept = {
  version: '1';
  role: string;
  envelope: 'nip59' | 'nip44';
  retention: number;
  relays: string[];
  methods: string[];
  pq?: PqReply;
};
```

When `pq` is negotiated, the inviter embeds its 64-byte hybrid key
(`k1_32B ‖ pq_digest_32B`) in the URI, committing to its ephemeral ML-KEM
encapsulation key `ek`:
1. `Connect` (responder → inviter) selects `pq: { suite }`.
2. `Accept` (inviter → responder) reveals `pq: { suite, ek }` (base64url).
3. `session_capabilities` (responder → inviter) verifies
   `SHA3-256("ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek) === pq_digest_32B` from the
   URI (aborting on mismatch), encapsulates `ct`, and sends `pq: { suite, ct }`.

Both peers derive directional 32-byte PQ session keys `(k_i2r, k_r2i)`
(`dkLen = 64`) via **SHAKE256** (FIPS 202, paired with FIPS 203 ML-KEM and
NIST SP 800-227) over
`("ercx-pq-v1:" ‖ suite ‖ ":" ‖ kem_ss ‖ psk ‖ salt ‖ SHA3-256(transcript))`,
where `psk` is the 32-byte invitation secret (with zero salt on initial
handshake) and `transcript` binds both `k1` pubkeys, `ek`, and `ct`. This
layered "two-lock" design keeps the inner PQ lock pure ML-KEM + PSK +
`XChaCha20-Poly1305` (`pq:v1:`) without stacking a redundant second elliptic
curve inside the outer NIP-59 (`secp256k1` + NIP-44 v2, `21059`/`1059`)
transport (direct `nip44` kind `24133` is rejected when `pq` is set). All
post-handshake payloads (JSON-RPC requests, responses, and `chunk:v1:` payload
events) are sealed under each peer's directional send/receive key while outer
Nostr events remain standard BIP-340 Schnorr NIP-01 events. `session_reconnect`
rotates both the outer ephemeral Schnorr transport key and the ML-KEM session
key via `pq: { suite, ek }` / `pq: { suite, ct }`, chaining `(k_i2r, k_r2i)`
as `(psk, salt)` into fresh directional epoch keys. With `pqPolicy: 'required'`,
both peers fail closed if PQ is omitted or downgraded.

`Connect` and `Accept` are closed objects. `methods` is each peer's sorted,
distinct supported controls and optional controls. It may contain no
application methods.

The inviter MUST silently discard a connect with a wrong sender, invalid member,
or failing version, secret, envelope, retention, role, or methods check. Such a
connect does not claim the secret or change state. The first valid connect
atomically claims the secret; later connects receive no reply and change no
state.

`Accept.role`, `Accept.envelope`, and `Accept.retention` MUST match the
invitation. `Accept.relays` MUST be a nonempty subset of the intersection. The
consumer MUST reject a mismatched sender or id, a mismatched field, a malformed
methods list, or relays outside the intersection.

A peer transitions `idle → connecting → active`. The consumer sends
`session_capabilities` with empty params. The inviter MUST reply with closed
`{ methods }` equal to the `Accept.methods` snapshot and activates after
publishing the reply. The consumer activates after receiving a matching closed
reply. A mismatched, malformed, or missing confirmation fails the attempt.

Before activation a peer MAY buffer at most 32 requests from the bound key and
replay survivors in receipt order after activation. No application request may
dispatch earlier.

A failure, rejection, timeout, or release during pairing returns the peer to
`idle`, clears attempt state and buffers, rotates its transport key, and
dispatches nothing. A locally closed session remains closed.

After activation the state is `active ⇄ reconnecting → closed`; `closed` is
terminal. Events from an earlier attempt or unbound sender MUST NOT create,
resume, or mutate a session. A malformed control from the bound peer closes the
session, except `session_batch`, `session_chunk`, and `session_chunk_ready`
validation failures and malformed request `chainId` values, which return
`-32602` without executing or closing. Invalid chunked responses fail the
pending call locally. Application and transient publication failures leave the
session active.

`session_reconnect` MUST return a nonempty set equal to the responder's
intersection with the proposed or current relays and rotate the transport key.
The proposal's `pubkey` becomes the new key after a new-key ping succeeds. A
peer without rotation support MUST NOT advertise the control. The proposer
keeps old and new subscriptions until a ping signed by the new key returns
`true`. Envelope, retention, invitation data, and selections survive; state
staged under the old key is discarded. Reconnect MUST be refused while work is
pending. With simultaneous proposals, the peer with the lower previous key
proceeds.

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

type EmptyParams = Record<string, never>;
type ProviderEvent = {
  name: 'connect' | 'disconnect' | 'chainChanged' | 'accountsChanged' | 'message';
  value: unknown;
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
  session_chunk: [ChunkRef, unknown];
  session_chunk_ready: [{ direction: 'request' | 'response'; id: number; sha256: Hex64 }, true];
};
```

`id` values are positive safe integers unique per direction. A response carries
exactly one of `result`, `error`, or `chunks`. The `chunks` variant is valid
only when the peer selected `session_chunk` in that sending direction.
`padding` is an opaque string of at most 4,096 UTF-8 bytes and MUST NOT affect
parsing, correlation, admission, or authorization.

Inbound requests MUST be deduplicated by `(sender, id)` for at least 900
seconds in a bounded table. A response without a pending request from the bound
peer closes the session, except duplicate completed-id responses and unmatched
chunk response descriptors, which are ignored.

`session_connect`, `session_capabilities`, `session_select`, `session_ping`, and
`session_close` require no selection. `session_chunk` and
`session_chunk_ready` are required capabilities and MUST be selected together
with application methods. Other `session_*` controls are optional and require
advertisement and directional selection. Application methods begin
unselected. The `session_` prefix is reserved.

`session_select` MUST replace the receiver's inbound set with the sorted
supported subset of the offer. Because `session_chunk` and
`session_chunk_ready` are required capabilities, an offer or reply omitting
either (including an empty `methods: []` offer) is a protocol error and MUST
close the session. The requester adopts a valid reply exactly. Selection is
directional transport admission, not account access or approval. A peer MUST
NOT infer inbound selection from an outbound result. A `session_capabilities`
result lists support, not grants.

`session_ping` confirms liveness or reconnect. Active `session_capabilities`
reflects current support.

`session_batch` contains 1..32 items and executes them in order without
atomicity, returning one result or error per item. The batch is rejected with
`-32602` without dispatch or session closure if an item is malformed,
duplicated, unselected, a control, `wallet_sendCalls`, an account-access or
connection method (`eth_requestAccounts`, `wallet_connect`,
`wallet_disconnect`), a subscription method (`eth_subscribe`,
`eth_unsubscribe`), a permission method (`wallet_*Permissions`,
`wallet_revokeExecutionPermission`), or a chain-change method
(`wallet_addEthereumChain`, `wallet_switchEthereumChain`). An item without
`chainId` inherits the batch `chainId`. `session_batch` and its responses
occupy one event. Requests do not fragment implicitly; a response exceeding
one event is chunked when needed.

### Chunked requests and responses

Chunk controls are required `connect=v1` capabilities and MUST be selected with
application methods. A peer without event preparation, authenticated outer
IDs, relay sizing, or subscription readiness MUST NOT pair.

```typescript
type ChunkRef = {
  events: Hex64[];
  totalBytes: number;
  sha256: Hex64;
  timeoutMs: number;
};
```

A header is either a `session_chunk` request with `ChunkRef` params or a
`{ id, chunks: ChunkRef }` response, retaining the original application request
ID. The body is UTF-8 JSON: closed `{ method, params?, chainId? }` for a request
or closed `{ result }` or `{ error }` for a response, without `id`. The body is
split into nonempty byte parts. Each part is plaintext
`chunk:v1:<index>:<base64url>` in a separately encrypted event using the
session envelope. `events` lists the pre-signed outer IDs in order. Transfer
metadata does not appear in public tags.

After accepting the header, the receiver readies its agreed-relay watch and
sends `session_chunk_ready` with `{ direction, id, sha256 }` in the opposite
direction. A matching ready control receives `true` and permits publication of
the prepared events; otherwise it receives `-32602` and no chunk is published.
Readiness does not acknowledge receipt or execution.

`events` contains 1..256 distinct lowercase 64-hex IDs, `totalBytes` is
1..4 MiB, and `sha256` is 64 lowercase hex digits. `timeoutMs` is 1..120,000 ms
from header send or receipt; readiness waits at most 20 seconds. The header and
each encrypted chunk MUST fit the strictest NIP-11 limits in the agreed
intersection. If either cannot fit, the transfer fails locally without changing
the relay set.

Each event MUST match the accepted outer ID, session peer, envelope, recipient,
kind, and expiry. Reassembly verifies order, exact length, and SHA-256 before
strict UTF-8 JSON parsing. `session_*` methods cannot be enclosed. Selection is
rechecked before execution. A response descriptor MUST match a pending call
from the bound sender and reserves that ID.

Unlisted events are not cached and chunk plaintext is not parsed as JSON-RPC.
Stored `1059` receivers SHOULD perform one bounded `ids` lookup at the deadline;
`21059` and `24133` receivers wait for live delivery only. Invalid reassembled
request JSON returns `-32602`; a missing or invalid chunk returns `-32603` for a
request or rejects a pending response locally without partial execution. A late
reply cannot complete a released ID. An uncertain result MUST NOT be retried
under a new ID.

At most four transfers and 4 MiB of chunk bytes may be pending per session.
Over-capacity headers are rejected before readiness. Staging is cleared on
failure, close, or reconnect. Session key epochs and original `(sender, id)`
deduplication apply to the entire transfer.

### EVM provider profile

Under `dapp`, the effective chain is request `chainId`, otherwise
[`eth_chainId`](https://eips.ethereum.org/EIPS/eip-695), otherwise the
invitation chain, normalized to minimal lowercase hexadecimal. An override does
not change provider state. Missing, malformed, or conflicting
`wallet_sendCalls.chainId` or malformed or conflicting
`wallet_watchAsset.options.chainId` values return `-32602`. Otherwise their
semantics follow [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) and
[EIP-747](https://eips.ethereum.org/EIPS/eip-747).

`session_event` carries closed `{ name, value }` with `name` one of `connect`,
`disconnect`, `chainChanged`, `accountsChanged`, or `message`. `value` follows
the corresponding EIP-1193 event shape; chain IDs are normalized,
`accountsChanged` contains at most 64 addresses, and `disconnect.message` and
`message.type` are nonempty. It returns `true`. Under `whisper`,
`session_event` returns `4200`.

### Errors

Other errors follow EIP-1193 and EIP-1474. `4901` applies only when the wallet
is connected to another chain.

| Condition | Code |
|---|---:|
| Unselected application method or optional control | `4100` |
| Unknown `session_*`; `session_event` under `whisper` | `4200` |
| Conflicting method-chain parameters | `-32602` |
| Effective chain unavailable or connected elsewhere | `4901` |
| Rejected `session_batch` | `-32602` |
| Invalid chunk header or reassembled JSON | `-32602` |
| Chunk timeout, capacity, or validation failure | `-32603` |
| Reconnect refusal or empty relay intersection | `-32002` |

## Rationale

Relay intersection prevents unilateral relay changes. Directional selection
separates transport capability from account permission. Pre-signed outer chunk
IDs avoid per-chunk control messages, while header-first readiness bounds
staging.

Dapp Connect uses NIP-59 (`21059`/`1059`) as its default outer envelope (with
direct `24133` permitted only for classical non-PQ sessions) and defines
its own invitation, request shape, controls, pairing order, hybrid PQ layer,
chunking, and reconnect. `dapp://` and `whisper://` invitations are interpreted
only by this specification. Standard NIP-46 `bunker://` and `nostrconnect://`
remain NIP-46 (direct `24133`); WalletConnect `wc:` and NIP-47
`nostr+walletconnect://` are separate protocols. The SDK exposes NIP-46 through
`DappConnect`/`DappConnectWallet` and this specification through
`ErcXDappConnect`/`ErcXDappConnectWallet`.

## Backwards Compatibility

This specification defines version `v1` and two profiles, `dapp` and
`whisper`. Unsupported versions, schemes, envelopes, codecs, and parameters are
rejected without reinterpretation.

## Test Cases

The [wire vectors](../tests/fixtures/raw/README.md) cover direct `24133`, ephemeral `21059`,
stored `1059`, control exchange, chunk transfer, and EVM methods. Conformance
tests MUST cover duplicate URI fields, invalid envelope and retention pairs,
secret replay, empty intersections, unselected methods, invalid chunk digests,
missing chunks, NIP-67 auth hints, and NIP-42 read failures. Local vectors do
not establish independent interoperability.

## Security Considerations

### Invitation interception

An invitation is a bearer capability. Disclosure allows another peer to claim
its secret. Expiry and atomic claim limit replay but do not prevent
interception. Unbound URI metadata can impersonate an application; identity
requires a trusted local binding.

### Relay observation, IP leaks, and key compromise

Relays observe client IP addresses, TLS/TCP connection timing, recipient `#p`
tags, event kinds, ciphertext sizes, and delivery timing. Even with ephemeral
pairwise keys and NIP-59 gift wraps, a relay (or colluding relays) can link
sessions to the same network endpoint or correlate request/response pairs by
IP address and timing. Direct `24133` also reveals the sender key; padding does
not hide the session. Mitigating IP and network-level correlation requires
transport anonymity outside this specification (such as Tor `.onion` relays or
proxies; see [TOR-RELAYS](research/TOR-RELAYS.md)). A compromised transport key
requires abandoning the session and pairing with fresh keys.

### Store-now-decrypt-later (SNDL) and post-quantum (PQ) limits

Classical `connect=v1` sessions rely on NIP-44 v2 (`secp256k1` ECDH + ChaCha20)
and BIP-340 Schnorr transport keys; a passive observer recording classical
events (`21059`, `1059`, or `24133`) can recover plaintexts once a
cryptographically relevant quantum computer (CRQC) is available. Hybrid PQ
sessions (`pq=ml-kem-768` / `ml-kem-1024`, NIP-59 only — direct `24133` is
rejected) protect all post-handshake payloads and `chunk:v1:` events with
directional SHAKE256 + Noble `XChaCha20-Poly1305` (`pq:v1:`) keys and rotate
both Schnorr and ML-KEM keys on `session_reconnect`. Handshake metadata before
`session_capabilities` activation (`origin`, `role`, `methods`, `relays`)
remains bounded by the outer NIP-59 layer. See [PQ-PKI](research/PQ-PKI.md).

### Resource exhaustion

Unsolicited wraps consume verification and decryption work before their
contents are known. Header-first readiness limits staging but not network-level
denial of service. Clients SHOULD bound inbound size and processing rate.
NIP-59 recipient tags and NIP-40 expiration provide neither anonymity nor secure
deletion.

## Copyright

Copyright and related rights waived via [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
