# `sdk/src/nostrconnect` specification

Status: alpha. Normative for standard NIP-46. ERC-X lives separately in
[`../ercx`](ERCX.md) and is not an extension of this module.

## 1. Scope

Nostr Connect (NIP-46) client and remote-signer pairing, transport, and RPC. This
module MUST NOT import domain libs; it uses only declared `dapp-connect/shared`,
`dapp-connect/pool`, and `dapp-connect/relay-info` subpaths. It MUST NOT accept ERC-X
connector links or add a compatibility fallback. See [protocol overview](../PROTOCOL.md)
for the NIP-46 vs Dapp Connect comparison; Dapp Connect EVM facades over this
module are documented in [EVM](EVM.md).

Modules: `protocol.ts` (wire types/parsers/pointers), `endpoint.ts` (generic
`Nip46Endpoint<TOptions>` with shared RPC lifecycle and handler registry),
`options.ts` (timing/limit mapping), `uri.ts`, `transport.ts`, `rpc.ts`,
`errors.ts`, `client.ts`, `remote-signer.ts`, and `peer.ts` (a discriminated
client/signer role union).

## 2. Transport

- Signed kind `24133`, one recipient `p` tag, NIP-44 v2 content.
- `bunker://` and `nostrconnect://` use this direct form. There is no wrapped or
  compressed mode. Pointers MUST be credential-free and have no path (other
  than `/`) or fragment; only known NIP-46 query parameters are consumed.
  `relay` repeats 1..8 normalized distinct URLs; singleton fields reject
  duplicates. Programmatic `ConnectionPointer` inputs are normalized with the
  same rules before use.
- Subscriptions are live-only (`limit:0`), verify signatures before decrypting,
  ignore NIP-40 expired events, dedupe event ids, and keep time-bounded
  `(sender, id)` request deduplication across relay overlap (900 s, 4,096-entry
  cap; a full table drops new requests). Delivery may be late or unordered;
  EOSE is readiness, not a final delivery barrier.
- Publishing succeeds when one relay accepts; relay switching keeps the previous
  subscription for 5 seconds. Both bunker and reverse pairing apply the pointer
  relay list before subscribing; the signer may then switch to its preferred list.
- When an explicit `debug` callback is configured,
  `NostrConnection.diagnostics()` returns bounded per-relay publish/failure
  snapshots. Production-default instances retain no diagnostics; diagnostics
  never change one-relay-success semantics.
- NIP-42 challenges are signed with the transport key by default. An optional
  application `authSigner` signs them with another key; the transport never stores account
  keys. `RelayPool` scopes sockets by auth identity because `nostr-tools` caches
  one AUTH per relay socket. Connections using `authSigner` receive a private
  scope because the signer identity is not derivable from the transport key.
- `relayInfo: true` fetches NIP-11 `limitation` values and rejects an encrypted
  event that exceeds the strictest advertised message/content/tag limit before
  publishing. Relay switches fetch the replacement relay set before readiness or
  publishing proceeds. Unadvertised relays impose no client-side limit.

## 3. Role-neutral peer

`NostrConnectPeer` composes the standard client/signer primitives and exposes one
A–B convenience surface:

- `pairing: 'client' | 'signer'` selects only the invite/accept primitive.
- `prepare()` returns `nostrconnect://` or `bunker://`.
- `connect()` pairs and resolves an active `ConnectionState`.
- `RemoteSigner.waitForActive()` resolves on peer activation and rejects on
  timeout or close; signer-side pairing uses it instead of polling.
- `state` on the client, signer, and peer is a cloned snapshot; callers cannot
  mutate active session state through the returned object.
- `handle()` and `request()` are available on both sides after pairing.

Application roles such as dapp/wallet are not part of this API. EVM, QR, dapp
metadata, and approval policy belong to the SDK/application layer.

## 4. Messages

- Standard request: closed `{ id, method, params: string[] }`; response: closed
  `{ id, result?, error? }` with at least one of `result` or `error`.
  `result:"auth_url"` may pair with `error:<URL>` for a challenge; the URL MUST
  be credential-free HTTP(S), otherwise the pending request is rejected. NIP-46
  requires a random string ID; this implementation emits random 32-byte hex
  IDs and applies local bounds.
- `bunker://` connects emit `[remote-signer-pubkey, secret]` plus requested
  permissions and/or JSON metadata in their spec positions, omitting absent
  trailing optionals. `nostrconnect://` responses must carry the secret result
  without an `error`. Standard metadata fields (`name`, `url`, `image`) are
  display hints only.
- NIP-46 methods are `connect`, `sign_event`, `ping`, `get_public_key`,
  `nip04_encrypt/decrypt`, `nip44_encrypt/decrypt`, `switch_relays`, and
  `logout`. The standard assigns client/remote-signer roles and signer-controlled
  relay switching.
- Unknown methods MUST return an error. Transport/lifecycle methods (`connect`,
  `ping`, `switch_relays`, `logout`, and the local `capabilities` probe) cannot
  be overridden; account methods such as `get_public_key`, `sign_event`, and the
  NIP-44 helpers are application handlers. `signEvent()` verifies the returned
  event signature, template fields, and user pubkey. A bunker signer replies
  only to connect-shaped payloads targeting its pubkey and ignores unrelated
  malformed payloads.
- The local non-standard `capabilities` probe takes `{}` and returns
  `{"supported":[...]}`; `negotiate()` restricts later outgoing methods to the
  returned set (the probe itself stays allowed).
- Runtime/session failures use `Nip46Error` with a stable `code`; remote wire
  errors use `remote_error`. Transport dependency errors are not reclassified.

## 5. Limits

- RPC JSON 64 KiB and 16 KiB param defaults; the Dapp Connect EVM facades raise both
  to 1 MiB because one param carries the JSON request. Configurable 30 s request
  timeout covering relay readiness and response, ≤16 params, ≤128-byte method.
- `NostrConnection` caps encrypted event content at 2× its configured JSON limit
  before decryption; its default event ceiling is 1 MiB.
- Pairing and interactive authorization default to separate configurable 30 s
  bounds (`pairingTimeoutMs`, `authTimeoutMs`).

## 6. Security

- NIP-44 lacks forward secrecy.
- Metadata is a hint; authorization stays local.
- No silent transport fallback and no ERC-X reinterpretation.
- Signers may receive an application-owned `ConnectionSecretStore`. Its atomic
  `claim` persists one-time-secret use; `release` rolls back failed acknowledgements.
  The core keeps only its bounded in-memory replay set and never adds persistence.

## 7. Open items

- External non-`nostr-tools` signer interoperability remains unverified.

## 8. References

- NIP-01/40/42/44/46; [protocol overview](../PROTOCOL.md).
