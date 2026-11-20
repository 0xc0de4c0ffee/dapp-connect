# Project status

Date: 2026-11-21. [Dapp Connect `connect=v1`](DAPP-CONNECT.md) is the
research target. Core recognizes `dapp://` and `whisper://` and confirms those
pairings with a ping before activation; legacy `web3://` remains explicitly
pre-draft. This does not establish full draft conformance or independent
interoperability. Standard NIP-46 is an optional SDK protocol. The
[manifest draft](DAPP-MANIFEST.md) is independently content-addressed.

## Validation

`bun run verify` passed on 2026-11-21 across core, SDK, boundary, research,
docs links, typecheck, build, pack, relays, and 18 Playwright UI tests.
`test:external` is opt-in; independent peers and hosted relays remain
unverified.

## Architecture

- `core/` (`dapp-connect`): shared relay pool/scope and pairwise ERC-X transport.
- `sdk/` (`@dapp-connect/sdk`): EVM facades, optional NIP-46 and WalletConnect,
  manifest discovery/validation/signatures, IPLD, capabilities, ENSv2, UI,
  connectors, catalog, relay policy, and storage.
- `relay/` and `example/` are development-only fixtures and demos.

Core retains pre-draft `web3` URI behavior. SDK endpoint defaults still use
`web3`; request `profile: 'dapp'` or `'whisper'` explicitly.

## Invariants

- Standard NIP-46 is separate; no cross-protocol reinterpretation or fallback.
- Requests are correlated and deduplicated for at least 900 s; signatures are
  verified before decryption; payloads and metadata are bounded.
- URI hints, peer methods, origins, names, and manifests grant no wallet
  permission. Selection is transport admission; approval is application-owned.
- Base controls are always available; optional controls are advertised and
  selected per direction. Ordinary requests remain single-event.
- Manifest `standards` are CID-bound publisher claims; compliance and approval
  require independent checks.

## Known gaps

The full list is in [TASK.md](TASK.md#open-local-gaps). Highest-impact items:

- Stored-wrap reception accepts an expiration range where the draft requires
  exact equality.
- NIP-40 positive retention proceeds when relay information is absent.
- Secret claim precedes relay-list validation, so malformed relays consume it.
- Empty reconnect intersection, malformed `chainId`, and rejected batches map
  to different errors than the draft.
- NIP-67 `auth` hints and post-readiness auth failures are not inspected.
- Manifest fetch accepts caller overrides above the draft limits; ENS
  contenthash inclusion proof is not enforced for arbitrary resolvers.
- Demo wallet acknowledges `evm_manifest` without verification.

## External gates

| Check | Configuration | Outstanding |
|---|---|---|
| NIP-46 | `EXTERNAL_BUNKER_URI` | independent signer |
| ERC-X | `EXTERNAL_ERCX_URI` | independent peer, both envelopes |
| NIP-42 / relays | `EXTERNAL_RELAY_URL`, `EXTERNAL_RELAYS` | hosted read policy, churn |
| WalletConnect | `WC_PROJECT_ID`, `WC_RELAY_URL` | independent peer |
| ENSv2 | live fixtures | Sepolia/mainnet reads |

See [submission gates](research/SUBMISSION.md).
