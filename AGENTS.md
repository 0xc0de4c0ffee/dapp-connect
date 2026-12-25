# Agent guide

## Scope

Keep `core/src` compact and pairwise: `wire/`, `transport/`, `methods/`, and
`session/` implement ERC-X over Nostr, with `profiles`, `errors`, and `rpc`
alongside; `common/` holds protocol-neutral helpers. ERC-X is
not NIP-46. `sdk/src/nostrconnect` is standard NIP-46 only; do not add removed
alpha surfaces, connector parameters, or compatibility fallbacks. Dapps and
wallets own accounts, chains, approvals, persistence, and UI. Do not add
storage, module frameworks, request ledgers, or implicit WalletConnect
translation.

Read `docs/PROTOCOL.md`, `docs/DAPP-CONNECT.md`, `docs/DAPP-MANIFEST.md`, and the
module specs under `docs/lib/` (index: `docs/SPEC-INDEX.md`) before protocol
changes. Update the matching module spec, `docs/INTEGRATION.md`, and
`docs/STATUS.md` when behavior or limits change.

## Invariants

- Standard `bunker://`/`nostrconnect://` remain direct NIP-46. ERC-X uses
  `dapp://` or `whisper://…?connect=v1` and a session-selected NIP-59 (`21059`
  at retention `0`, `1059` at `1..300` s) or direct NIP-44 (`24133`, retention
  `0`) envelope. There is no legacy profile. Never add silent fallback, profile
  reinterpretation, or compression.
- ERC-X transport keys are ephemeral and pairwise; account keys stay in
  application handlers.
- Preserve request correlation, time-bounded `(sender, id)` deduplication,
  bounded payloads, readiness ordering, close races, atomic one-time-secret
  claim, invite expiry, closed control objects, and relay-overlap cleanup.
- `session_select` is directional transport admission, not account permission or
  approval. Connections are symmetric; `role` values are application labels.
- Verify Nostr signatures before decrypting and keep NIP-40/42/44/46/59 behavior
  aligned with specifications.
- Manifest, ABI, clear-signing, method hints, identities, origins, and names are
  application context (peer claims unless locally bound), never authorization.
  Manifest retrieval and verification stay in `@dapp-connect/sdk/manifest`; core
  transport ignores `manifest`.
- SDK EVM extensions live in `sdk/src/evm/` (`DappConnect`/`DappConnectWallet` for NIP-46,
  `ErcXDappConnect`/`ErcXDappConnectWallet` for ERC-X). WalletConnect session CAIP-2/10 identifiers, `wc:`, IRN, X25519/HKDF,
  topics, and `wc_session*` stay strictly in `sdk/src/walletconnect/`. NIP-47
  (`nostr+walletconnect://`) is a separate Lightning protocol.
- Relay connections are pooled and reference-counted (`core/src/common/pool.ts`,
  `RelayPool` + `RelayScope`): sockets are isolated by NIP-42 auth
  identity, per-subscription leases hold overlap relays until closed, and key
  rotation updates the scope's auth identity.
- Content addressing (`sdk/src/ipld/`) computes CIDv1 over canonical
  uncompressed bytes and verifies multihashes before decoding.
- Local relays under `relay/` are development-only and in-memory.

## Validation

Run before committing:

```sh
bun run test:core
bun run test:sdk
bun run test:boundary
bun run test:research
bun run check:docs
bun run typecheck
bun run build
bun run build:examples
bun run test:pack
bun run test:relay
bun run test:relay:wc
bun run test:ui
git diff --check
```

Do not commit `.playwright-mcp/`, relay data, dependencies, build output, or
`archive/`.

## Repository conventions

- Bun + strict TypeScript; source imports include `.ts` extensions.
- Dependency direction: `core/src/{session,methods,transport,wire,rpc,profiles,errors}` →
  `core/src/common/*`; SDK modules
  depend on core through declared `dapp-connect` package subpaths only. Core never
  imports SDK; SDK EVM never imports WalletConnect. Optional SDK NIP-46 and
  WalletConnect import core via `dapp-connect/shared`, `dapp-connect/pool`, and
  `dapp-connect/relay-info`; do not restore removed core entrypoints.
- Keep package exports stable except for the reviewed breaking move of
  NIP-46 and WalletConnect to SDK subpaths.
- Add regression tests for every fix using local relays or test doubles.
- Keep documentation compact and reference authoritative NIPs/ERCs.
- Repository-local commits use author `0xc0de4c0ffee`.
