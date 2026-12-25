# Protocol overview and NIP-46 comparison

[Dapp Connect](DAPP-CONNECT.md) `connect=v1` is the proposed wire
specification. `dapp-connect/ercx` implements `dapp` and `whisper` profiles
without a legacy scheme or fallback; see [implementation status](STATUS.md).
Accepting a scheme does not establish full conformance or independent
interoperability.

Conceptually, Dapp Connect follows [Nostr Connect (NIP-46)][nip46]: a pairwise
NIP-44-encrypted session over Nostr relays authenticated by signed kind `24133`
events. It extends that model with EVM and application profiles rather than
redefining NIP-46. There are two distinct compositions in this repository:

1. **Standard NIP-46 + EVM method profile** — `DappConnect` /
   `DappConnectWallet` (`@dapp-connect/sdk/evm`) compose the standard
   `NostrConnectClient` / `RemoteSigner` from `@dapp-connect/sdk/nostrconnect`.
   This is literally NIP-46 with Ethereum RPC method names carried as NIP-46
   methods using one JSON-string parameter.
2. **Dapp Connect `connect=v1` (ERC-X)** — `Session` / `Transport`
   (`dapp-connect/ercx`) and `ErcXDappConnect` / `ErcXDappConnectWallet`
   (`@dapp-connect/sdk/evm`) implement the proposed invitation, directional
   selection, chunking, reconnect, and provider-event protocol.

These are separate wire profiles. Sharing Nostr kinds, NIP-44, relay pools, and
EVM codecs does not make their payloads interchangeable.

## Specification comparison

| Layer | Standard NIP-46 | Proposed Dapp Connect (`connect=v1`) |
|---|---|---|
| Concept | Client ↔ remote signer | Symmetric peers with `dapp` (EIP-1193/EVM) and `whisper` (application RPC) profiles |
| Pairing | `bunker://` or `nostrconnect://`; one-time secret | `dapp://` or reverse `whisper://…?connect=v1`; authority, role, chain, expiry, one-time secret, readiness before connect |
| Pairing proof | `connect` request/response carrying secret or `"ack"` | Atomic secret claim, relay intersection, `Accept` echo, `session_capabilities` confirmation |
| Keys | Client transport key and remote-signer key; account keys app-owned | Ephemeral pairwise transport keys that rotate on reconnect; account keys app-owned |
| Relays | Pointer relays; signer-controlled `switch_relays` | Normalized intersection of both peer sets; `session_reconnect` proposes relays + fresh key |
| Encryption | NIP-44 v2 | NIP-44 v2 (same primitive) |
| Wire | Direct kind `24133`, one `p` tag, outer `24133` signed by sender | Invite-selected direct `24133` (retention `0`), ephemeral NIP-59 `21059`, or stored NIP-59 `1059` with NIP-40 expiration `1..300` s |
| Event checks | Verify signature, kind, single recipient, NIP-40 expiry, then decrypt | Verify outer/seal/rumor layers, timestamps, expiry, single recipient/tags, bounds, then decrypt |
| RPC shape | `{id: random_string, method, params: string[]}`; response `{id, result?, error?}` | `{id: positive_integer, method, params?, chainId?, padding?}`; response `result`, `error`, or `chunks` |
| Methods | `connect`, `sign_event`, `ping`, `get_public_key`, NIP-04/44 helpers, `switch_relays`, `logout` | Base/optional `session_*` controls plus selected application methods; `session_` is reserved |
| Permissions | Requested `perms` hints; remote signer approves/ignores | URI/`Connect` method hints; directional `session_select` admission; approval stays application-owned |
| Errors | String `error`; unknown methods must error | JSON-RPC-style `{code, message, data?}` with EIP-1193/EIP-1474 mappings |
| Auth challenge | `{result:"auth_url", error:URL}` response, client displays URL and waits same ID | No built-in challenge response; application method errors/policy own approval flows |
| Large payloads | Implementation limits only; no standard chunking | Required `session_chunk`/`session_chunk_ready` event-ID transfer |
| Close | `logout` request/`"ack"` courtesy hint | `session_close` handshake or bounded local close; terminal `closed` state |
| Metadata | `name`, `url`, `image` query/metadata JSON hints | Optional `origin`, `manifest`, chain/profile hints; peer claims, never authorization |
| Identity/authorization | Remote signer owns user keys; client requests signing | Transport keys authenticate only the session; wallet/application owns accounts, chains, approvals, and permissions |
| EVM method params | Standard NIP-46 one JSON param: `params[0] = JSON.stringify(request.params)` | Direct JSON `params` object/array plus envelope `chainId`; `session_event` carries EIP-1193 events |

### Shared and intentionally different behavior

- **Shared:** kind `24133` as the direct/encrypted carrier (and NIP-59 rumor
  kind), NIP-44 v2, secp256k1/Nostr signatures, single `p`-tag recipient
  filtering, NIP-40 expiration handling, NIP-11 relay limits, NIP-42 relay auth,
  relay-scoped sockets, request/response correlation, duplicate suppression,
  and app-owned account keys.
- **Different by design:** URI schemes/parsers, request ID types, wire objects,
  method namespaces, pairing handshakes, relay selection, NIP-59 envelope
  support, chunking, reconnect key rotation, and error objects. A peer MUST NOT
  infer or translate one profile from the other.
- **EVM profile difference:** `DappConnect` speaks standard NIP-46 method names
  (`eth_accounts`, `personal_sign`, etc.) with one JSON-string param and
  JSON-string result. `ErcXDappConnect` speaks `connect=v1` requests with typed
  `params`, request `chainId`, `session_event`, and negotiated `session_*`
  controls. `EvmConnector`/ABI helpers are an overlay usable over either
  dialect; they do not change the underlying wire profile.

## Code-level comparison

| Concern | NIP-46 module (`sdk/src/nostrconnect/`) | Dapp Connect core (`core/src/`) |
|---|---|---|
| URI/pointer parsing | `protocol.ts` (`parseMetadata`, `parseSecret`, `permissionList`, `relayList`), `uri.ts` (`parseConnectionPointer`, `createBunkerUri`, `createNostrConnectUri`) | `wire/uri.ts`, `wire/uri-authority.ts`, `wire/uri-query.ts`, `wire/uri-manifest.ts` |
| Signed event build/open | `transport.ts` (`NostrConnection`) using kind `24133` + NIP-44 v2 | `wire/envelope.ts`, `transport/outbound.ts`, `transport/receive.ts` |
| Wire parsers | `protocol.ts` closed `parseRequest`/`parseResponse`; `rpc.ts` correlation/dedupe | `wire/validation.ts` closed request/response/control/chunk validators; `rpc.ts` correlation/dedupe |
| Pairing/lifecycle | `client.ts` (`connect`, reverse secret discovery), `remote-signer.ts` (`accept`, secret claim), `endpoint.ts` | `session/session.ts`, `session/pairing.ts`, `session/handshake.ts`, `session/connect-responder.ts`, `session/state.ts` |
| RPC dispatch | `ConnectionRpc` handlers + built-in `ping`/`switch_relays`/`logout`/`capabilities` | `methods/controls.ts`, `methods/registry.ts`, `methods/selection.ts`, `methods/provider-event.ts` |
| Large messages / recovery | None in standard NIP-46; relay overlap only | `session/chunk*.ts`; `session/reconnect.ts` |
| EVM composition | `sdk/src/evm/peer.ts`, `dapp.ts`, `wallet.ts` over NIP-46 | `sdk/src/evm/ercx.ts` over core `Session` |
| Shared layers | `dapp-connect/shared` EVM codec/debug/dedupe, `dapp-connect/pool`, `dapp-connect/relay-info` | Same shared core modules plus `nostr-tools`/`@noble` crypto primitives |

NIP-46 URI parsing accepts only credential-free, path-free, fragment-free
`bunker://` and `nostrconnect://` forms. NIP-46 request/response objects use
their spec shapes (`id` string; request has `method` + `params`; response has
`result` and/or `error`). The standard module also exposes a local
`capabilities` probe extension documented in
[the NIP-46 module contract](lib/NOSTRCONNECT.md); it is not part of NIP-46.
`connect` optional parameters are emitted in spec positions when present.

## No fallback

- Standard NIP-46 pointer parsing accepts only `bunker://` and
  `nostrconnect://`. It does not interpret Dapp Connect invitations.
- Dapp Connect parsing accepts `dapp://` or `whisper://` with `connect=v1`;
  it does not reinterpret NIP-46 links.
- A failed parse or validation MUST NOT switch profiles. Peers must agree on the
  profile before subscribing or publishing.
- WalletConnect (`wc:`) and NIP-47 (`nostr+walletconnect://`) remain separate
  protocols and are never translated into either Nostr profile.
- Direct kind `24133` is shared at the Nostr layer only. NIP-46 numeric IDs
  vs string IDs, and NIP-46 object-shape vs `connect=v1` request shape, are
  rejected rather than coerced.

## Boundary

Core owns keys, pairing, relay intersection, envelope, correlation, selection,
reconnect, and cleanup. Applications own accounts, chains, provider policy,
approvals, persistence, RPC, and metadata. WalletConnect and NIP-47 remain
separate.

See [Dapp Connect](./DAPP-CONNECT.md), [module contracts](./SPEC-INDEX.md),
[the NIP-46 module](lib/NOSTRCONNECT.md), [EVM composition](lib/EVM.md), and
[integration URI routing](./INTEGRATION.md#1-uri-routing).

[nip46]: https://github.com/nostr-protocol/nips/blob/master/46.md
