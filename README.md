# Dapp Connect

> **DRAFT — not production-ready.** This repository contains proposed
> specifications, research, and a local reference implementation. Local tests
> pass, but independent interoperability and external relay/ENS checks are
> unverified. Do not use it to custody funds or authorize real accounts.

The [Dapp Connect `connect=v1` draft](./docs/DAPP-CONNECT.md) specifies
`dapp://` and reverse `whisper://` invitations with an invite-selected
NIP-59/NIP-44 encrypted envelope. The [manifest draft](./docs/DAPP-MANIFEST.md) defines
content-addressed application metadata. Pairing and metadata are implemented
locally; neither grants account access or approval.

## Profiles

- **ERC-X core (`core/src/ercx/`):** `dapp://`, `whisper://…?connect=v1`, and
  explicit pre-draft `web3://`; invite-fixed envelope and directional method
  admission.
- **NIP-46 (`sdk/src/nostrconnect/`):** standard `bunker://` and
  `nostrconnect://` over direct kind `24133`.
- **WalletConnect v2 (`sdk/src/walletconnect/`):** separate `wc:`/CAIP
  session; not translated to either Nostr profile.

Profiles do not fall back or reinterpret each other. Accounts, chains,
approval, persistence, and UI remain application-owned.

## Layout

- `core/src/` (`dapp-connect`): ERC-X transport and relay primitives.
- `sdk/src/` (`@dapp-connect/sdk`): NIP-46, WalletConnect, EVM, manifest, IPLD,
  capabilities, ENS, UI, and connectors.
- `relay/`, `example/`, `tests/`, `ui-tests/`: local fixtures, demos, and checks.
- `docs/`: specifications, module contracts, status, and research.

## Quickstart

```sh
bun install
bun run all          # local relays + both demos; logs go to logs/*.log
bun run verify       # full local validation
```

## Documentation

- [Dapp Connect draft](./docs/DAPP-CONNECT.md)
- [Manifest draft](./docs/DAPP-MANIFEST.md)
- [Protocol overview](./docs/PROTOCOL.md) and [integration](./docs/INTEGRATION.md)
- [Module specs](./docs/lib/) and [research notes](./docs/research/README.md)
- Development logs: [logs/](./logs/README.md)
- [Status](./docs/STATUS.md), [tasks](./docs/TASK.md), [agent guide](./AGENTS.md)
