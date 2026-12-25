# Nostr Connect (NIP-46)

Status: alpha. Normative for standard NIP-46. Dapp Connect is a separate
protocol in [ERCX](ERCX.md).

## Scope

Nostr Connect (NIP-46) client, remote signer, peer wrapper, transport, URI
pointers, and RPC. The module uses declared `dapp-connect/shared`,
`dapp-connect/pool`, and `dapp-connect/relay-info` subpaths. EVM facades over
this module are described in [EVM](EVM.md).

Modules: `protocol.ts` (types, parsers, pointers, metadata), `endpoint.ts`
(shared RPC lifecycle and handlers), `options.ts`, `uri.ts`, `transport.ts`,
`rpc.ts`, `errors.ts`, `client.ts`, `remote-signer.ts`, and `peer.ts`.

## Transport

- Direct signed kind `24133` with one recipient `p` tag and NIP-44 v2 content.
- `bunker://` and `nostrconnect://` pointers are credential-free, contain no
  path other than `/` and no fragment, and are validated for known query fields.
  `relay` repeats 1..8 normalized distinct URLs. Singleton fields reject
  duplicates. Programmatic pointers are normalized with the same rules.
- Subscriptions are live-only (`limit: 0`). Signatures are verified before
  decrypting; expired NIP-40 events are ignored; event IDs and `(sender, id)`
  requests are deduplicated for 900 seconds in a 4,096-entry table.
- Publishing rotates through relays one at a time, fails over on rejection, and
  cools down rejected relays; it succeeds when one relay accepts. Relay
  switching retains the prior subscription for 5 seconds. Bunker and reverse
  pairing apply pointer relays before subscribing; the signer may switch relays
  through `switch_relays`.
- Optional `debug` enables bounded per-relay diagnostics. Diagnostics never
  change one-relay-success semantics.
- NIP-42 challenges use the transport key unless an application `authSigner` is
  configured. Connections with `authSigner` receive a private relay scope.
- `relayInfo: true` applies the strictest advertised NIP-11 limits before
  publishing and on relay switches. Unadvertised relays impose no limit.

## Peer

`NostrConnectPeer` composes client and signer primitives with one symmetric
surface:

- `pairing: 'client' | 'signer'` selects the pairing primitive.
- `prepare()` returns a `nostrconnect://` or `bunker://` pointer.
- `connect()` pairs and resolves an active `ConnectionState`.
- `RemoteSigner.waitForActive()` resolves on activation and rejects on timeout
  or close; signer pairing uses it without polling.
- `state` returns a cloned snapshot.
- `handle()` and `request()` are available on both sides after pairing.

Application roles, metadata policy, approval, EVM methods, and transport UI
belong to the SDK/application layer.

## Messages and methods

- Request: closed `{ id, method, params: string[] }`. Response: closed
  `{ id, result?, error? }` with at least one of `result` or `error`. Request
  and response IDs are random 32-byte hexadecimal strings.
- `result: "auth_url"` may accompany `error: <URL>` for a challenge. The URL
  MUST be credential-free HTTP(S); invalid values reject the pending request.
- `bunker://` connects send `[remote-signer-pubkey, secret]` plus permissions
  and/or JSON metadata in NIP-46 positions, omitting absent trailing optionals.
  `nostrconnect://` responses carry the secret without `error`. Metadata is a
  display hint.
- Methods: `connect`, `sign_event`, `ping`, `get_public_key`,
  `nip04_encrypt`/`decrypt`, `nip44_encrypt`/`decrypt`, `switch_relays`, and
  `logout`. Unknown methods return an error. Transport and lifecycle methods
  cannot be overridden; account methods are application handlers.
- `signEvent()` verifies the returned event signature, template fields, and
  expected user pubkey. A signer replies only to connect-shaped payloads that
  target its pubkey and ignores unrelated malformed payloads.
- Local non-standard `capabilities`: request `{}` returns
  `{"supported":[...]}`. `negotiate()` restricts later outgoing methods to the
  returned set; the probe remains allowed.

## Limits and timing

RPC JSON defaults to 64 KiB and params to 16 KiB. `DappConnect` and
`DappConnectWallet` raise both to 1 MiB for the JSON EVM parameter. Request
timeout defaults to 30 seconds and includes relay readiness. Pairing and
interactive authorization have separate 30-second defaults
(`pairingTimeoutMs`, `authTimeoutMs`). Up to 16 params and a 128-byte method are
accepted. Encrypted event content is capped at 2x the configured JSON limit
before decryption; the default event ceiling is 1 MiB.

## Security

- NIP-44 does not provide forward secrecy.
- Metadata, origin, and pubkeys are hints until authorized locally.
- A signer may provide an application `ConnectionSecretStore` with atomic
  `claim` and rollback `release`. The NIP-46 module keeps only a bounded
  in-memory replay set.
- Runtime failures use `Nip46Error.code`; remote errors use `remote_error`.
- Bunker, reverse pairing, and request parsing do not accept Dapp Connect
  invitations or messages.

## Open items

External non-`nostr-tools` signer interoperability remains unverified.
