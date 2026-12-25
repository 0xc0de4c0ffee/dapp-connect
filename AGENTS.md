# Agent guide

## Scope

Keep `core/src` compact and pairwise: `wire/`, `transport/`, `methods/`, and
`session/` implement ERC-X over Nostr; `common/` holds protocol-neutral helpers.
`sdk/src/nostrconnect` implements standard NIP-46. NIP-46, Dapp Connect,
WalletConnect, and NIP-47 use independent parsers and sessions. Dapps and
wallets own accounts, chains, approvals, persistence, and UI. Avoid storage
frameworks, request ledgers, and implicit protocol translation.

Read `docs/PROTOCOL.md`, `docs/DAPP-CONNECT.md`, `docs/DAPP-MANIFEST.md`, and
`docs/lib/` (index: `docs/SPEC-INDEX.md`) before protocol changes. Update the
matching module specification, `docs/INTEGRATION.md`, and `docs/STATUS.md` when
behavior or limits change.

## Invariants

- Standard `bunker://` and `nostrconnect://` use direct NIP-46. Dapp Connect uses
  `dapp://` or `whisper://…?connect=v1` and the invitation-selected NIP-59
  (`21059` at retention `0`, `1059` at `1..300` s) or direct NIP-44 (`24133`,
  retention `0`) envelope. Compression is not defined. Profiles are parsed and
  validated independently.
- Transport keys are ephemeral and pairwise; account keys stay in application
  handlers.
- Preserve request correlation, time-bounded `(sender, id)` deduplication,
  bounded payloads, readiness ordering, close races, atomic secret claim,
  invitation expiry, closed controls, and relay-overlap cleanup.
- `session_select` is directional transport admission, separate from account
  permission and approval. Connections are symmetric; `role` is an application
  label.
- Verify Nostr signatures before decrypting and follow NIP-40/42/44/46/59.
- Manifests, ABIs, descriptors, method hints, identities, origins, and names are
  application context. Untrusted values remain display context. Manifest
  retrieval and verification live in `@dapp-connect/sdk/manifest`; core
  transport does not inspect manifests.
- SDK EVM extensions live in `sdk/src/evm/`: `DappConnect` and
  `DappConnectWallet` for NIP-46, `ErcXDappConnect` and
  `ErcXDappConnectWallet` for Dapp Connect. WalletConnect CAIP-2/10 identifiers,
  `wc:`, IRN, X25519/HKDF, topics, and `wc_session*` live in
  `sdk/src/walletconnect/`. NIP-47 is a separate Lightning protocol.
- Relay connections are pooled and reference-counted in `core/src/common/pool.ts`:
  sockets are isolated by NIP-42 auth identity, subscription leases retain
  overlap relays, and key rotation updates the auth identity.
- Content addressing in `sdk/src/ipld/` uses CIDv1 over canonical bytes and
  verifies multihashes before decoding.
- Local relays under `tests/relay/` are development fixtures.

## Validation

Run before committing:

```sh
bun run test:core
bun run test:sdk
bun run test:boundary
bun run test:research
bun run check:docs
bun run check:raw
bun run typecheck
bun run build
bun run build:examples
bun run build:site
bun run test:pack
bun run test:relay
bun run test:relay:wc
bun run test:ui
git diff --check
```

Do not commit `.playwright-mcp/`, relay data, dependencies, build output,
`LOGBOOK.md`, local OpenCode configuration, or `archive/`.

## Conventions

- Bun and strict TypeScript; source imports include `.ts` extensions.
- Dependency direction: `core/src/{session,methods,transport,wire,rpc,profiles,errors}`
  depend on `core/src/common/*`; SDK modules use declared `dapp-connect`
  subpaths. Core never imports SDK; SDK EVM never imports WalletConnect.
- Keep package exports stable.
- Add regression tests for fixes using local relays or test doubles.
- Keep documentation compact and reference authoritative NIPs and ERCs.
- Repository-local commits use author `0xc0de4c0ffee`.
