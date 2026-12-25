# Specifications and module contracts

[Dapp Connect `connect=v1`](DAPP-CONNECT.md) and the
[Dapp manifest](DAPP-MANIFEST.md) are proposed specifications. The implemented
`session_chunk`/`session_chunk_ready` event-ID transfer supports large
requests and chunked responses; draft profiles require a chunk-capable channel
and both controls in Connect and Accept. There is no legacy profile or fallback;
[one-way indexed chunk delivery](research/SIMPLE-CHUNKS.md) remains research.
The manifest draft is addressed by its envelope CID; name resolution is
host-owned policy, not manifest discovery, and SDK discovery accepts explicit
CID or relative-path references only. Signature domains are fixed by the draft;
no contenthash or subpath proof is used.

## Names

| Name | Refers to |
|---|---|
| `dapp-connect` | This repository. |
| `dapp-connect-workspace` | Root workspace package (private; not published). |
| `dapp-connect`, `@dapp-connect/sdk` | Package names for `core/` and `sdk/`; both are private until publication. |
| Dapp Connect | Repository-level product name for the implementation. |
| pairwise session / session invitation | Generic names used by the ERC draft texts; the drafts assign no brand. |
| ERC-X | Standalone protocol code and tests (`core/src/`); not a draft title. |

## Document authority

| Document | Defines | Does not define |
|---|---|---|
| [Dapp Connect](DAPP-CONNECT.md) | Proposed `v1` invitation/session, base controls and EVM profile | Optional inline invitation/handshake research, SDK defaults, wallet approval |
| [Protocol overview](PROTOCOL.md) | NIP-46 relationship and profile comparison, no-fallback routing | A second wire definition |
| [Dapp manifest](DAPP-MANIFEST.md) | Application graph, content addressing, verified fetch | Session admission, name resolution, account grants, compiler provenance |
| `docs/lib/` contracts below | Current module APIs, optional wire extensions and implementation limits | Conformance of every module to an ERC draft |
| [Integration](INTEGRATION.md) | How to compose current APIs and perform host-owned checks | A second definition of either ERC wire |
| [Status](STATUS.md) / [tasks](TASK.md) | Local evidence, gaps and work remaining | Protocol requirements |
| [Research](research/README.md) | Alternatives and experiments | Advertised or enabled features |

Normative language in a module contract applies to that module or opt-in
extension, not automatically to the base ERC. A draft/implementation mismatch
is a conformance gap to record, not a reason to silently reinterpret either.
SDK examples illustrate composition; they are not additional protocol branches.

| Module contract | Owner / boundary | Tests |
|---|---|---|
| [Shared](lib/SHARED.md) | Core contracts, EVM codec, bounded diagnostics, dedupe | `core/tests/common` |
| [Relay pool](lib/POOL.md) | Auth-scoped sockets and subscription leases | `core/tests/common` |
| [Relay subscription](lib/POOL.md) | Per-relay EOSE hints, NIP-42 retry, CLOSED evidence | `core/tests/common/relay-subscription.test.ts` |
| [Relay info](lib/RELAY-INFO.md) | NIP-11 discovery and limits | `core/tests/ercx`, `sdk/tests/nostrconnect` |
| [NIP-46](lib/NOSTRCONNECT.md) | Standard `bunker://`/`nostrconnect://` only | `sdk/tests/nostrconnect` |
| [Current ERC-X core](lib/ERCX.md) | `dapp://`/`whisper://` pairing; default-enabled `session_chunk`/`session_chunk_ready`; not certified interoperable | `core/tests/ercx` |
| [WalletConnect](lib/WALLETCONNECT.md) | Separate WC v2/CAIP session | `sdk/tests/walletconnect` |
| [EVM](lib/EVM.md) | SDK provider/wallet facades, ABI connector, optional RPC | `sdk/tests/evm` |
| [IPLD](lib/IPLD.md) | Content-addressed block exchange | `sdk/tests/ipld` |
| [ENS](lib/ENS.md) / [identity](lib/IDENTITY.md) | ENSv2 reads / pure identity syntax | `sdk/tests/ens.test.ts`, `sdk/tests/identity.test.ts` |
| [Capabilities](lib/CAPABILITIES.md) | Sign, message, and sats application helpers; not new core transports | `sdk/tests/capabilities` |

The current SDK manifest APIs and known draft differences are documented in
[integration](INTEGRATION.md#4-manifest-and-ens)
and [status](STATUS.md#known-gaps); the [manifest ERC](DAPP-MANIFEST.md) is
the proposed wire specification, not an SDK module contract. Tests:
`sdk/tests/manifest`.

[Raw wire vectors](raw/README.md) pair decrypted JSON-RPC with signed Nostr
events and include one canonical DAG-CBOR variant of one signed manifest graph.
`bun run check:raw` verifies
their signatures, payloads, CIDs, and linked leaf bytes; these specimens are
not independent-peer interoperability evidence.

Core never imports SDK; SDK EVM never imports WalletConnect. Optional NIP-46
and WalletConnect entrypoints are SDK subpaths. UI, connector factories,
catalog, relay policy, and storage are host-facing SDK utilities, not new wire
specifications. Their public entrypoints and test commands are listed in
[integration](INTEGRATION.md#6-sdk-ui-and-local-operations).
[Status and external gates](STATUS.md); [work plan](TASK.md).
