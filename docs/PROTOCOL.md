# Protocol overview

[Dapp Connect `connect=v1`](DAPP-CONNECT.md) (pairwise ephemeral-e2ee sessions
over Nostr relays) and
[Nostr Connect (NIP-46)](https://github.com/nostr-protocol/nips/blob/master/46.md)
are separate profiles. They share Nostr signed events, NIP-44 encryption, relay
transport, and EVM method names, but use distinct URI schemes, request shapes,
pairing procedures, and control methods. A peer MUST parse and execute only the
profile identified by its input.

| Layer | NIP-46 | Dapp Connect `connect=v1` |
|---|---|---|
| Roles | Client and remote signer | Symmetric peers with `dapp` or `whisper` profile |
| Invitation | `bunker://` or `nostrconnect://` | `dapp://` or `whisper://` with `connect=v1` |
| Pairing | `connect` request and response with secret or acknowledgement | Secret claim, relay intersection, `Accept`, and `session_capabilities` echo |
| Keys | Client and signer transport keys; account keys app-owned | Ephemeral transport keys, rotated on reconnect; account keys app-owned |
| Relays | Pointer relays; signer may switch | Normalized intersection; `session_reconnect` proposes relays and a fresh key |
| Encryption | NIP-44 v2 | NIP-44 v2; optional hybrid `k1 + pq` (`ml-kem-768` / `ml-kem-1024`) + `XChaCha20-Poly1305` inner wrap |
| Carrier | Direct kind `24133` signed by sender | Selected direct `24133`, ephemeral NIP-59 `21059`, or stored NIP-59 `1059` with NIP-40 expiry |
| Request | `{id: string, method, params: string[]}` | `{id: positive integer, method, params?, chainId?, padding?}` |
| Response | `{id, result?, error?}` | `result`, `error`, or `chunks` response variant |
| Methods | NIP-46 methods and `perms` hints | Base and optional `session_*` controls plus directionally selected application methods |
| Approval | Remote signer policy | Wallet-owned; method selection is transport admission only |
| Large payloads | Implementation-defined | Required `session_chunk` and `session_chunk_ready` transfer |
| Close | `logout` | `session_close` handshake or bounded local close |
| Metadata | Name, URL, image hints | Origin, manifest, chain, and profile hints; all are untrusted peer claims |

## SDK compositions

- **NIP-46 EVM façade:** `DappConnect` / `DappConnectWallet` compose
  `NostrConnectClient` / `RemoteSigner` from
  `@dapp-connect/sdk/nostrconnect`. EVM calls use standard NIP-46 methods with
  one JSON-string parameter.
- **Dapp Connect EVM façade:** `ErcXDappConnect` /
  `ErcXDappConnectWallet` compose `Session` and `Transport` from
  `dapp-connect/ercx`. Calls use structured params, optional request `chainId`,
  `session_event`, and negotiated `session_*` controls.
- **WalletConnect:** `@dapp-connect/sdk/walletconnect` implements the separate
  WalletConnect v2 CAIP session and EVM adapter.
- **NIP-47:** `nostr+walletconnect://` is a Lightning protocol and is not
  handled by these modules.

The EVM connector, manifest APIs, IPLD exchange, and capability helpers are
SDK layers over these protocols. They do not alter the underlying wire profile.

## Implementation map

| Concern | NIP-46 (`sdk/src/nostrconnect/`) | Dapp Connect (`core/src/`) |
|---|---|---|
| URI and pointer parsing | `protocol.ts`, `uri.ts` | `wire/uri*.ts` |
| Signed event transport | `transport.ts` | `wire/envelope.ts`, `wire/pq.ts`, `wire/chunk-frame.ts`, `transport/outbound.ts`, `transport/receive.ts` |
| Wire validation | `protocol.ts` | `wire/validation.ts` |
| RPC correlation and dedupe | `rpc.ts` | `rpc.ts` |
| Pairing and lifecycle | `client.ts`, `remote-signer.ts`, `endpoint.ts` | `session/*.ts` |
| Dispatch and selection | `rpc.ts` handlers | `methods/*.ts` |
| Chunking and reconnect | Not standardized | `session/chunk*.ts`, `session/reconnect.ts` |
| EVM composition | `sdk/src/evm/peer.ts`, `dapp.ts`, `wallet.ts` | `sdk/src/evm/ercx.ts` |

NIP-46 exposes a local `capabilities` probe as a non-standard SDK extension,
documented in [lib/NOSTRCONNECT](lib/NOSTRCONNECT.md). Core owns peer transport,
pairing, selection, chunking, reconnect, and cleanup. Applications own
accounts, chains, approvals, persistence, and metadata policy.

See [Dapp Connect](DAPP-CONNECT.md), [module contracts](SPEC-INDEX.md),
[NIP-46 module](lib/NOSTRCONNECT.md), [EVM composition](lib/EVM.md), and
[integration](INTEGRATION.md).
