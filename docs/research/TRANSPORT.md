# Transport design notes

Informative only. The [Dapp Connect draft](../DAPP-CONNECT.md) is the target;
standard NIP-46 remains separate.

## URI and identity

| Authority | Meaning |
|---|---|
| 64 lowercase hex | ephemeral transport key |
| `npub` | input/display; normalize to hex before signing |
| `0x` + 40 hex | Ethereum address hint |
| DNS / ENS | application or domain hint |

Authorities, `origin`, `methods`, and `manifest` are claims, never permission.
A key authority omits `pubkey` and `origin`; an omitted chain means `1`;
`dapp` is the target EVM profile; `web3` is pre-draft. `whisper` is pairwise
application RPC and is not EIP-627-compatible.

ERC-X reuses NIP-46 kind `24133` and NIP-44 payloads, optionally inside NIP-59.
The URI, `session_*` handshake, pairwise keys, and directional selection
separate it from NIP-46 methods. There is no fallback or parameter translation
between NIP-46, ERC-X, WalletConnect, or NIP-47.

## Controls and ownership

| Control | Purpose |
|---|---|
| `session_connect` | establish session and relay intersection |
| `session_capabilities` | advertise methods and optional controls |
| `session_select` | replace one direction's admitted set |
| `session_ping` | confirmation and liveness |
| `session_close` | terminate and release state |
| `session_batch` | 1..32 independent selected calls |
| `session_reconnect` | rotate key and relay set |
| `session_event` | EIP-1193 provider events (`dapp` only) |

Connect, capabilities, select, ping, and close are base controls. Other controls
and application methods start unselected. Relay sets are intersected at connect
and change only through authenticated reconnect. The session owns transport;
the EVM profile owns chain context and signing display; the application owns
accounts, approval, persistence, and RPC.

## Permission layers

| Layer | Question |
|---|---|
| URI/manifest `methods` | informational hints |
| `session_capabilities` / `session_select` | which method names may cross this direction |
| EIP-2255 / ERC-7715 / RPC policy | which account, chain, or action is permitted |
| Per-request approval | whether this operation executes |

Selection encodes no account, chain, amount, deadline, or wallet permission.

## Research only

**Handshake piggybacking:** add `offers`/`wants` to Connect/Accept and carry the
reverse selection in the existing confirmation exchange. This keeps four
messages and does not alter v1 `session_ping`; it needs a versioned decision.

**Self-contained invitations:** flat DAG-CBOR or identity-CID encoding can avoid
a gateway but needs canonical decoding, bounds, and one source of truth. CAR is
unnecessary for one flat invite. Encoding is not secrecy: an invitation is
bearer material. None of this is a v1 wire or URI grammar.

## Envelope and relay routing

All modes use one recipient `p` tag: NIP-59 `21059` (ephemeral), NIP-59 `1059`
plus one NIP-40 expiration (stored catch-up), or direct kind `24133` encrypted
with NIP-44. NIP-44 does not define the kind, expiry, storage, or relay auth;
those come from NIP-59/40/42. A `route` parameter is rejected.

| Mode | Relay sees | Retention |
|---|---|---|
| `nip59` ephemeral | wrapper key, recipient, time, size | none |
| `nip59` stored | above plus expiration | bounded replay |
| `nip44` direct | sender key, recipient, time, size | none |

NIP-42 authenticates the connection, not the event. NIP-59 hides the sender key
behind a fresh wrapper; NIP-42 can still expose the authenticated subscriber.
Neither mode hides IP, relay choice, timing, or size. Reconnect changes `p` but
leaves those linkable.

Use positive retention only for short catch-up; do not treat the direct mode as a
privacy upgrade.

## `whisper://`

`whisper://` selects pairwise application RPC over the same transport. It does
not reuse Whisper topics, envelopes, proof-of-work, TTL, bloom filters,
discovery, or devp2p framing. The scheme is unregistered and needs registration
or a replacement name before broad deployment.
