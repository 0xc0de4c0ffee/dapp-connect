# Work plan

Specifications: [Dapp Connect](DAPP-CONNECT.md) and
[Dapp Manifest](DAPP-MANIFEST.md). Status: [project status](STATUS.md).
Research: [notes](research/README.md).

## Implemented

- **Core (`dapp-connect`):** `dapp://` and `whisper://` pairing, NIP-59
  `21059`/`1059` (and classical direct `24133`), 32B classical / 64B hybrid
  (`k1 ‖ pq_root`) URI keys with RFC 6962 binary Merkle commitments, 1.5-RTT
  URI-verified ML-KEM-768/1024 handshake, directional SHAKE256 `(k_i2r, k_r2i)`
  keys, Noble `XChaCha20-Poly1305` `pq:v1:` framing across requests and
  `chunk:v1:` payloads, NIP-59-only PQ enforcement, `pqPolicy`, reconnect
  Schnorr + ML-KEM rotation, NIP-11 limit merge, auth-scoped relay pool,
  atomic secret claim, correlation/dedupe, and `Session.onClose`.
- **SDK (`@dapp-connect/sdk`):** EVM facades (`strictSignerOnly`, `pqPolicy`),
  manifests (DAG-CBOR, CIDv1, default signature verification, bounded streaming),
  IPLD, ENS, capabilities, NIP-46, WalletConnect, unified `ConnectModal`,
  connectors, catalog, relays, and state.
- **Examples & site:** Path-routed SPAs/PWAs (`404.html` + `_redirects`),
  distinct Dapp (warm amber) and Wallet (cool emerald) light/dark themes,
  preloaded `font-display: swap` fonts, Activity under Overview, remote
  disconnect banner, seamless ConnectModal-to-approval handoff, opt-in PWA
  notifications and blinking tab title alerts on both sides, passkey PRF
  transient signing, and static HTML docs site.
- **Conformance fixtures (`check:raw`):** 70 signed events, 1 DAG-CBOR
  manifest variant, 3 chunk envelopes, and 1 deterministic PQ hybrid vector
  (64-byte Merkle URI, multi-suite proof, ML-KEM-1024 decapsulation, SHAKE256
  directional keys, and `pq:v1:` inner frame inside NIP-59 `21059`).

## Open work (next session)

### Core & PQ

- [ ] Integrate `core/src/wire/chunk-frame.ts` (single-pass binary inner chunk
      framing + opt-in non-secret bulk `deflate-raw`) into live
      `chunk-outgoing.ts` / `chunk-incoming.ts` transfers.
- [ ] Evaluate adding `x-wing` (`@noble/post-quantum/hybrid.js`
      `ml_kem768_x25519`) as an optional suite alongside `ml-kem-768`/`1024`.
- [ ] Decide whether to retire classical direct `24133` (`envelope=nip44`) from
      `connect=v1` before finalization (leaving direct `24133` to NIP-46 only).
- [ ] Decide whether chunking can be disabled on a capable transport, and bound
      oversized-response publish latency without relying on requester timeout.
- [ ] Validate channel claims for chunk support beyond outer event-ID shape.

### SDK & boundaries

- [ ] Consider splitting `sdk/src/ui/modal.ts` flow renderers into a helper
      module and adding interactive suite selection (`ml-kem-768` / `1024`) to
      the ConnectModal PQ toggle.
- [ ] Decide the trustless CAR proof requirement for manifest leaves and
      whether `EvmAccessManifest` / `evm_manifest` remain long-term.
- [ ] Keep `core/` dependency-minimal (`@noble/*` + `nostr-tools` only) and
      preserve one-way `core/ <- sdk/` and `evm <-/- walletconnect` boundaries.

### Verification, docs & submission

- [ ] Install Playwright Chromium (`npx playwright install chromium`) and run
      `bun run test:ui` to verify live browser flows end-to-end.
- [ ] Run external interoperability gates (`EXTERNAL_BUNKER_URI`,
      `EXTERNAL_ERCX_URI`, `EXTERNAL_RELAY_URL`, `WC_PROJECT_ID`, ENSv2).
- [ ] Finalize ERC numbers, authors, CC0/EIP-1 headers, and scheme/media-type
      registrations (`dapp:`, `whisper:`, `application/vnd.ercx.manifest+cbor`).

## Local verification

```sh
bun run test && bun run test:research && bun run check:docs && bun run check:raw
bun run typecheck && bun run build && bun run build:examples && bun run build:site
bun run test:pack && bun run test:relay && bun run test:relay:wc
git diff --check
```
