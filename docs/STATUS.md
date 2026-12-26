# Project status

Date: 2026-12-26. The [Dapp Connect](DAPP-CONNECT.md) and [manifest](DAPP-MANIFEST.md)
drafts are the wire specifications. Core implements `dapp://` and `whisper://`
pairwise ephemeral-e2ee sessions with capability confirmation and optional
hybrid post-quantum encryption (`ml-kem-768` / `ml-kem-1024`, 64-byte
`k1 ‖ pq_digest` URI keys, 1.5-RTT URI-verified handshake, directional
SHAKE256 keys, Noble `XChaCha20-Poly1305` `pq:v1:` framing across requests and
chunks, NIP-59-only PQ enforcement, `pqPolicy`, and reconnect KEM rotation).
Standard NIP-46, WalletConnect, ENS, and NIP-47 remain separate modules.

## Validation

Local suite passes: core 223, SDK 342, boundary/entrypoints 7, research 1,
`check:docs` (34 files), `check:raw` (70 signed events, 1 DAG-CBOR manifest
variant, 3 chunk envelopes, 1 PQ hybrid Merkle/AEAD vector), typecheck, build,
examples build, `build:site`, pack, `test:relay`, `test:relay:wc`, and
`git diff --check`.

Coverage includes relay policy, EVM facades and RPC context, bounded
manifest/catalog/WalletConnect/NIP-46 validation, strict CID/DAG-CBOR/base
codecs, passkey PRF wallet derivation, and example composition. Examples build as relative-path SPAs/PWAs with path-routed views, GitHub Pages
`404.html` and IPFS `_redirects`, persisted editable relay settings, separated
trust policy, relay allowlists, and production-only cache-versioned service
workers. Stylesheets are inlined in the document head with critical first-paint
colors and preloaded `font-display: swap` fonts; shared trust, runtime-config,
connection-detail, settings, and approval-context helpers keep both examples
aligned. Documentation pages share the sticky site header navigation.
ConnectModal deduplicates config rows, collapses pairing details, traps focus,
announces status, and disconnects pending approvals on close. On the wallet,
ConnectModal holds smoothly across the initial `evm_manifest` handoff so the
approval dialog replaces it without a blank-screen flash. Both examples include
an opt-in PWA/SPA notification controller with blinking document title alerts
for pending approvals, background responses, and remote disconnects. The wallet
stores only credential IDs and public addresses locally; every EVM signature
requests a fresh passkey assertion and zeroes its transient key.
Browser flows are verified through Playwright MCP, including manifest
approval waiting, rejection reset, multi-session pairing, and public-relay
pairing from the built site; `test:ui` requires Chromium. `test:external` is
opt-in.

## Architecture

- `core/` (`dapp-connect`): ERC-X transport, session, relay pool, relay
  subscription seam, and NIP-11 handling.
- `sdk/` (`@dapp-connect/sdk`): EVM facades, manifests, IPLD, ENS,
  capabilities, NIP-46, WalletConnect, UI, connectors, catalog, relays, state.
- `example/` and `tests/relay/`: browser examples and in-memory development
  relays consuming declared package entrypoints.

`dapp` is the default profile; `whisper` carries application RPC. Both require
chunk-capable channels, method advertisements, capability confirmation, and
directional selection.

## Invariants

- NIP-46, Dapp Connect, WalletConnect, and NIP-47 use independent parsers and
  sessions.
- Requests correlate by direction and deduplicate `(sender, id)` for at least
  900 seconds. Signatures are verified before decryption; payloads and metadata
  are bounded.
- Invitation hints, peer methods, origins, names, and manifests are untrusted
  context. Selection admits transport methods; wallets own account access and
  approvals.
- Base controls are always available. Optional controls are advertised and
  selected per direction. Chunk controls are required capabilities.
- Manifest `standards` are publisher claims; compliance and approval require
  independent checks.

## Known gaps

Full list: [TASK.md](TASK.md).

- Oversized-response publish failure relies on requester timeout; chunking
  cannot be disabled; missing retained NIP-59 chunks use one bounded ID lookup.
- Manifest leaves are single CID-verified blocks; plain JSON, DAG-JSON, DAG-PB,
  and UnixFS are excluded. Discovery accepts explicit CID or path only; name
  resolution is host-owned; trustless CAR proof is open.
- Default manifest retrieval (`fetchManifest`, `fetchManifestHttp`,
  `fetchManifestCid`) verifies `envelope.signatures` whenever present;
  `loadSignedManifestPresentation` adds optional `trustedOrigin` and
  `trustedSigners` constraints.
- `EvmConnector.announce()` retains the last accepted acknowledgement as
  `acknowledged` for host policy; it does not gate `binding()` or
  `Rpc.sendTransaction()`.
- The example wallet validates `evm_manifest` structurally and asks for
  acknowledgement; it does not verify the author or grant future policy.

## External gates

| Check | Configuration | Outstanding |
|---|---|---|
| NIP-46 | `EXTERNAL_BUNKER_URI` | independent signer |
| ERC-X | `EXTERNAL_ERCX_URI` | independent peer, both envelopes |
| NIP-42 / relays | `EXTERNAL_RELAY_URL`, `EXTERNAL_RELAYS` | hosted read policy, churn |
| WalletConnect | `WC_PROJECT_ID`, `WC_RELAY_URL` | independent peer |
| ENSv2 | live fixtures | Sepolia/mainnet reads |
| Manifest gateways | local Kubo 5001/8080, Tacit API/Filebase/Orbitor/Pinata | local, Tacit API, Orbitor verified; Filebase 504 and Pinata timeout observed |

See [submission gates](research/SUBMISSION.md).
