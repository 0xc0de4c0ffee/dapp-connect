# Dapp Connect work plan

Target: [Dapp Connect](DAPP-CONNECT.md), [Manifest](DAPP-MANIFEST.md), and
[Integration](INTEGRATION.md). Status: [project status](STATUS.md).
Research: [notes](research/README.md).

Internal-only v0 R&D: clean core/SDK/demo boundaries, no legacy profiles,
compatibility shapes, or silent fallbacks. External peers, hosted relays, and
live fixtures are deferred until internal work is finalized for wider review.

## Done locally

- Core protocol: `dapp://`/`whisper://` pairing with capabilities confirmation,
  NIP-59 (`21059`/`1059`) and direct NIP-44-in-`24133`, NIP-11 limit merge,
  auth-scoped pool/scope, atomic secret claim, expiry, early-request buffer,
  dedupe, reconnect verification, chunk transfer.
- Relay admission seam: per-relay NIP-67 EOSE hints, NIP-42 `auth-required:`
  retry, per-relay CLOSED read failures, readiness revocation, stored lookup.
- Manifest: exact-byte canonical DAG-CBOR roots, single-block leaves,
  explicit CID/path discovery, signature verification, opt-in trusted origin
  and signer checks; inline wrappers, unreferenced blocks, and invalid known
  fields reject while bounded unknown extensions remain CID-bound.
- Completed response IDs time-bounded; relay info pruned; reconnect reply
  failure closes symmetrically; chunk prepared IDs validated.
- SDK NIP-46 and WalletConnect subpaths; EVM facades and `EvmConnector`
  acknowledgement retention (informational only); ENSv2 reads via viem.
- Demos use declared package entrypoints only; shared controllers stay compact
  and route through `example/shared/ercx-demo.ts` with `relayInfo: true`.

## Open internal work

### Core

- [ ] Decide whether chunking may be disabled on a capable transport; keep
      single-event ordinary requests and bounded stored-ID lookup.
- [ ] Oversized-response publish failure currently relies on requester timeout.
- [ ] Harden channels that claim chunk support without authenticated outer IDs
      beyond event-ID format checks.
- [ ] Add missing regressions: superseded reconnect with busy waiter, manifest
      signature rejection in default retrieval, demo manifest acknowledgement.
- [x] Split oversized core/SDK modules: URI authority/manifest/query, relay
      policy/receive, connect-responder, manifest value/cbor/decode/model/parse,
      EVM ABI types/codec, modal types/DOM, and DAG-CBOR reader methods.
- [x] Core class/module audit: merged `RelayScope` into `common/pool.ts`,
      removed `transport/relay-info.ts` facade, split `Transport` outbound into
      `transport/outbound.ts`, and split chunk transfer into
      incoming/outgoing/types modules; examples now import SDK-only surfaces.
- [ ] Review remaining high-complexity paths after the split:
      `inbound.ts` `#receiveRequest`, `controls.ts` `invoke`,
      `walletconnect/session.ts` receive, `evm/metadata.ts` decode, and
      `evm/proxy.ts` resolve.

### SDK

- [x] Cross-compared NIP-46 spec/code with the Dapp Connect sessions and EVM
      facades: tightened NIP-46 pointer URI shape, closed request/response
      parsing, reverse-pairing error handling, optional connect parameter
      positions, and programmatic pointer normalization; documented the
      specification and code comparison in `PROTOCOL.md`, `EVM.md`, and
      `NOSTRCONNECT.md`.
- [ ] Decide trustless CAR proof claim; keep single-block leaf rule and no
      recursive retrieval.
- [ ] Demo wallet `evm_manifest`: verify author or explicitly document host
      policy; never imply acknowledgement grants future permission.
- [x] Dependency boundary re-reviewed: base64/base32/base36/varint use
      `@scure/base`/`multiformats`; CID/DAG-CBOR use `multiformats` +
      `@ipld/dag-cbor`/`cborg` strict wrappers; EVM ABI/selectors/digests use
      `viem`; metadata CBOR uses `cborg`; core stays on `nostr-tools` +
      `@noble/hashes`; DAG-JSON root/leaf support removed; manifest schema
      decoding is local over DAG-CBOR (see `research/DEPENDENCIES.md`).
- [ ] Optional direct stored NIP-44 mode: explicit kind/policy decision; no
      reinterpretation of retention-`0` NIP-44 or NIP-46.
- [x] Example sides redesigned over shared `ercx-demo` helpers: NIP-11 enabled,
      negotiated method chips, bounded selection wait, reconnect helper,
      wallet lock clears the account and stale preview, and latest SDK types are used.
- [ ] Decide whether SDK `EvmAccessManifest` / `evm_manifest` overlay stays and
      whether a manifest `Resource { link, path }` is needed.

### Docs and cleanup

- [x] Keep `docs/lib/` aligned with module boundaries; one owning spec per
      optional control; avoid duplicating wire rules in integration/research.
- [x] Update INTEGRATION/STATUS/TASK and `docs/research/ERC-REVIEW.md` after
      structural changes, including DAG-JSON removal and strict SDK audit fixes.
- [x] Example pages redesigned as hash-routed SPAs with separated overview,
      protocol, activity, and settings layouts; relay allowlist and persistence
      summaries; structured bounded logs; theme persistence; static ERC-X
      markup; production-only PWA; and a WebAuthn PRF passkey wallet (no stored
      or generated private keys).
- [x] Keep Playwright checks through the MCP browser workflow; added
      `ui-tests/examples.spec.ts` for reject/retry, signing-only negotiation,
      and wallet lock flows; `ui-tests/` remains an optional CLI harness.
- [ ] Keep stealth notifications, CREATE2 escrow, and refund timeout as
      research until salt/key co-location and clawback costs are resolved.
- [ ] CID content-root subpaths remain unsupported; gateway resolver refuses
      paths; explicit relative HTTP paths stay a separate discovery input.

## Local validation

Run after behavioral changes:

```sh
bun run test:core && bun run test:sdk && bun run test:boundary
bun run test:research && bun run check:docs && bun run check:raw
bun run typecheck && bun run build && bun run build:examples
bun run build:site && bun run test:pack && bun run test:relay && bun run test:relay:wc
git diff --check
```

Browser smoke checks use Playwright MCP against the local relay/examples
(`bun run relay`, `bun run dev:dapp`, `bun run dev:wallet`). Local signed
fixtures validate formats, not peer delivery or interoperability.

## Deferred after finalize and review push

### External

- [ ] Independent NIP-46 signer (`EXTERNAL_BUNKER_URI`).
- [ ] Independent ERC-X peer, both envelopes (`EXTERNAL_ERCX_URI`).
- [ ] Hosted NIP-42/multi-relay read policy and churn
      (`EXTERNAL_RELAY_URL`, `EXTERNAL_RELAYS`); chunk vectors on `21059`,
      `1059`, `24133`; unsolicited-wrap cost.
- [ ] Independent WalletConnect peer (`WC_PROJECT_ID`, `WC_RELAY_URL`).
- [ ] ENSv2 live Sepolia/mainnet fixtures.
- [ ] Independently reproduce root/signature vectors; local tests are not
      interoperability evidence.

### Submission

- [ ] Assign ERC numbers, named authors, distinct `discussions-to` threads;
      resolve relative links and final `requires`.
- [ ] Pin mutable NIP references; confirm CC0 and EIP-1 formatting.
- [ ] Register `dapp:`/`whisper:` (RFC 7595) and
      `application/vnd.ercx.manifest+cbor` (BCP 13).
- [ ] Review package/branding identifiers; preserve signature domains for CID
      compatibility.
- [ ] Decide the `dapp-connect/ercx` export migration note
      (`ercXUriForSession`, `parseErcXChain`, `ercXSecretBytes` removed).
