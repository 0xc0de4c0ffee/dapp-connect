# Specifications and module contracts

[Dapp Connect](DAPP-CONNECT.md) and the [Dapp Manifest](DAPP-MANIFEST.md) are
the proposed wire specifications. `docs/lib/` documents the current module APIs
and implementation limits. Research notes are informative and do not extend
either wire format.

## Names

| Name | Refers to |
|---|---|
| `dapp-connect` | This repository and core package. |
| `@dapp-connect/sdk` | SDK package. |
| Dapp Connect | Repository-level implementation name. |
| ERC-X | Standalone core protocol implementation in `core/src/` and `core/tests/`. |

## Authority

| Document | Defines | Does not define |
|---|---|---|
| [Dapp Connect](DAPP-CONNECT.md) | `connect=v1` invitation, session, controls, chunking, and EVM profile | SDK defaults, wallet approval, or host policy |
| [Dapp Manifest](DAPP-MANIFEST.md) | Manifest graph, content addressing, retrieval, and signatures | Session admission, name resolution, or account grants |
| [Protocol overview](PROTOCOL.md) | Relationship between NIP-46, Dapp Connect, and WalletConnect; module map | A second wire specification |
| `docs/lib/` | Module contracts and implementation limits | Conformance to unrelated modules |
| [Integration](INTEGRATION.md) | API composition, host-owned checks, examples, and local operation | Wire rules owned by the specifications |
| [Status](STATUS.md), [tasks](TASK.md) | Local evidence, gaps, and remaining work | Protocol requirements |
| [Research](research/README.md) | Alternatives, experiments, and design notes | Implemented wire behavior |

Normative language in a module contract applies to that module or its optional
extensions. Draft and implementation differences are recorded as gaps.

| Module | Boundary | Tests |
|---|---|---|
| [Shared](lib/SHARED.md) | Core contracts, EVM codec, diagnostics, dedupe | `core/tests/common` |
| [Relay pool](lib/POOL.md) | Auth-scoped sockets and subscription leases | `core/tests/common` |
| [Relay subscription](lib/POOL.md) | Per-relay EOSE hints, NIP-42 retry, CLOSED evidence | `core/tests/common/relay-subscription.test.ts` |
| [Relay info](lib/RELAY-INFO.md) | NIP-11 parsing and limits | `core/tests/ercx`, `sdk/tests/nostrconnect` |
| [NIP-46](lib/NOSTRCONNECT.md) | Standard `bunker://` and `nostrconnect://` | `sdk/tests/nostrconnect` |
| [ERC-X core](lib/ERCX.md) | `dapp://` and `whisper://` implementation | `core/tests/ercx` |
| [WalletConnect](lib/WALLETCONNECT.md) | WalletConnect v2/CAIP session and EVM adapter | `sdk/tests/walletconnect` |
| [EVM](lib/EVM.md) | EVM facades, ABI connector, optional RPC | `sdk/tests/evm` |
| [IPLD](lib/IPLD.md) | CID blocks, DAG-CBOR traversal, block exchange | `sdk/tests/ipld` |
| [ENS](lib/ENS.md), [identity](lib/IDENTITY.md) | ENS reads and identity syntax | `sdk/tests/ens.test.ts`, `sdk/tests/identity.test.ts` |
| [Capabilities](lib/CAPABILITIES.md) | Sign, message, and sats helpers | `sdk/tests/capabilities` |

Manifest SDK APIs are summarized in
[integration](INTEGRATION.md#4-manifest-and-ens). Raw wire vectors are
described in [raw/README](../tests/fixtures/raw/README.md). Core does not import the SDK; SDK EVM
does not import WalletConnect. UI, connectors, catalog, relay policy, storage,
and examples are host-facing utilities.

See [integration](INTEGRATION.md#6-sdk-ui-and-local-operation),
[status](STATUS.md#known-gaps), and [work plan](TASK.md).
