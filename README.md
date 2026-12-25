# Dapp Connect

Dapp Connect is a research implementation of pairwise, NIP-44 encrypted
application-to-wallet sessions over Nostr relays. It includes two proposed
specifications:

- [Dapp Connect](docs/DAPP-CONNECT.md): `dapp://` and `whisper://`
  invitations, NIP-59/NIP-44 envelopes, directional method selection,
  chunking, reconnect, and EVM provider methods.
- [Dapp Manifest](docs/DAPP-MANIFEST.md): content-addressed DAG-CBOR manifests
  for contract ABIs, clear-signing descriptors, icons, and display context.

The protocol is a draft. Local tests verify formats and behavior, not
independent interoperability or production safety. Do not use accounts or
funds with this repository.

## Protocols

- **Dapp Connect `connect=v1` (`core/`):** pairwise sessions with
  `ErcXDappConnect` and `ErcXDappConnectWallet`.
- **NIP-46 (`sdk/src/nostrconnect/`):** standard `bunker://` and
  `nostrconnect://` flows with `DappConnect` and `DappConnectWallet`.
- **WalletConnect v2 (`sdk/src/walletconnect/`):** separate CAIP session and EVM
  adapter.
- **NIP-47:** separate Lightning protocol; not implemented here.

Each protocol has its own URI parser, wire format, and session lifecycle.
Shared Nostr and EVM primitives do not make their payloads interchangeable.

## Repository layout

- `core/src/` (`dapp-connect`): transport, session, relay pool, and relay
  subscription primitives.
- `sdk/src/` (`@dapp-connect/sdk`): EVM, manifests, IPLD, ENS, capabilities,
  NIP-46, WalletConnect, UI, connectors, catalog, relays, and state.
- `example/`: browser examples for the dapp and passkey wallet.
- `site/`: static home page source and styles for the documentation site.
- `docs/`: specifications, module contracts, status, and research notes.
- `tests/`: boundary tests, fixtures, local relays, UI tests, and test scripts.

## Commands

```sh
bun install
bun run test:core
bun run test:sdk
bun run all          # local relay + both examples
bun run manifest     # build deterministic example Dapp Manifest static files
bun run manifest:pin # pin through local Kubo API (5001), verify gateways
bun run build:site   # static home, docs, /dapp, and /wallet into dist/
bun run preview:site # preview dist/ on port 4173
```

Production builds use the public relays `wss://relay.damus.io/`,
`wss://relay.nostr.net/`, and `wss://relay.primal.net/`. Local development uses
`ws://127.0.0.1:4444/relay`. Override relays with `VITE_NOSTR_RELAYS` or
`VITE_USE_LOCAL_RELAY=1`.

## Documentation

- [Dapp Connect specification](docs/DAPP-CONNECT.md)
- [Dapp Manifest specification](docs/DAPP-MANIFEST.md)
- [Protocol overview](docs/PROTOCOL.md) and [integration guide](docs/INTEGRATION.md)
- [Module contracts](docs/SPEC-INDEX.md) and [research notes](docs/research/README.md)
- [Project status](docs/STATUS.md), [work plan](docs/TASK.md), and [agent guide](AGENTS.md)
