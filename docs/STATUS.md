# Project status

Date: 2026-12-25. [Dapp Connect `connect=v1`](DAPP-CONNECT.md) is the research
target. Core implements `dapp://` and `whisper://` with capabilities-confirmed
pairing; there is no legacy scheme or fallback. The
[manifest draft](DAPP-MANIFEST.md) is independently content-addressed. Standard
NIP-46, WalletConnect, and ENS remain separate modules.

## Validation

Local suite passes: core 207, SDK 326, boundary/entrypoints 7, research 1,
`check:docs`, `check:raw` (70 signed events, 1 DAG-CBOR manifest variant, 3
chunk envelopes), typecheck, build, examples build, pack, `test:relay`,
`test:relay:wc`, `build:site` (static home, rendered docs, `/dapp`, `/wallet`),
and `git diff --check`. Coverage includes relay policy, EVM
facades/RPC context, bounded manifest/catalog/WalletConnect/NIP-46 validation,
strict library-backed CID/DAG-CBOR/base encodings, passkey PRF wallet
derivation, and example composition. Examples build as relative-path
SPAs/PWAs with separated settings, relay allowlists, production-only
cache-versioned service workers, and user-approved updates. Browser flows are
smoke-checked through Playwright MCP; `test:ui` requires Chromium.
`test:external` is opt-in and deferred.

## Architecture

- `core/` (`dapp-connect`): protocol-only pairwise ERC-X transport/session,
  shared relay pool/scope, relay-subscription seam, and NIP-11 handling.
- `sdk/` (`@dapp-connect/sdk`): EVM facades, manifest validation/fetch/
  signatures, IPLD, ENS, capabilities, NIP-46, WalletConnect, UI, connectors,
  catalog, relay policy, and state.
- `relay/` and `example/`: development-only fixtures and demos consuming
  declared package entrypoints only.

`dapp` is the default profile; `whisper` carries application RPC. Both require
chunk-capable channels, method advertisements, and capabilities confirmation.

## Invariants

- Standard NIP-46 is separate; no cross-protocol reinterpretation or fallback.
- Requests correlate and dedupe `(sender, id)` for at least 900 s; signatures
  are verified before decryption; payloads and metadata are bounded.
- URI hints, peer methods, origins, names, and manifests grant no wallet
  permission. Selection is transport admission; approval is application-owned.
- Base controls are always available; optional controls are advertised and
  selected per direction. Ordinary requests remain single-event; chunk controls
  are required in every profile.
- Manifest `standards` are CID-bound publisher claims; compliance and approval
  require independent checks.

## Known gaps

Full list: [TASK.md](TASK.md).

- Oversized-response publish failure relies on requester timeout; chunking
  cannot be disabled; missing retained NIP-59 chunks use one bounded ID lookup.
- Manifest leaves are single CID-verified blocks; plain `json`, DAG-JSON,
  DAG-PB, and UnixFS are excluded. Discovery takes explicit CID/path only; name resolution
  stays host-owned; trustless CAR proof remains open.
- `loadSignedManifestPresentation` verifies every signature and applies optional
  `trustedOrigin`/`trustedSigners` constraints; unsigned display stays separate.
- `EvmConnector.announce()` retains the last accepted ack as `acknowledged` for
  host policy but never gates `binding()` or `Rpc.sendTransaction()`.
- Demo wallet structurally validates `evm_manifest` and prompts for
  acknowledgment; it does not verify the author or grant future policy.
- Remaining regressions: superseded reconnect with busy waiter, default
  retrieval manifest signature rejection, demo manifest acknowledgement.

## External gates (deferred)

| Check | Configuration | Outstanding |
|---|---|---|
| NIP-46 | `EXTERNAL_BUNKER_URI` | independent signer |
| ERC-X | `EXTERNAL_ERCX_URI` | independent peer, both envelopes |
| NIP-42 / relays | `EXTERNAL_RELAY_URL`, `EXTERNAL_RELAYS` | hosted read policy, churn |
| WalletConnect | `WC_PROJECT_ID`, `WC_RELAY_URL` | independent peer |
| ENSv2 | live fixtures | Sepolia/mainnet reads |

See [submission gates](research/SUBMISSION.md).
