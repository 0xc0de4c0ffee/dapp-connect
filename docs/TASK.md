# Work plan

Specifications: [Dapp Connect](DAPP-CONNECT.md) and
[Dapp Manifest](DAPP-MANIFEST.md). Status: [project status](STATUS.md).
Research: [notes](research/README.md).

## Implemented

- Core: `dapp://` and `whisper://` pairing, NIP-59 `21059`/`1059` and direct
  `24133` envelopes, NIP-11 limit merge, auth-scoped relay pool and
  subscriptions, atomic secret claim, expiry, early-request buffer,
  correlation/dedupe, reconnect rotation, and chunk transfer.
- Relay admission: per-relay EOSE hints, NIP-42 `auth-required:` retry,
  CLOSED failure evidence, readiness revocation, and stored-ID lookup.
- Manifest: canonical DAG-CBOR envelope/root, single-block leaves, explicit
  CID/path discovery, signature verification, optional trusted origin/signer
  checks, bounded streaming retrieval, and extension preservation.
- SDK: NIP-46 and WalletConnect modules, EVM facades, ABI connector, optional
  RPC adapter, IPLD exchange, ENS reads, capabilities, UI, connectors, catalog,
  relays, and state.
- Examples: shared composition helpers, NIP-11 discovery, negotiated methods,
  bounded selection wait, reconnect helper, passkey PRF wallet, separated
  settings and relay allowlist, multi-session wallet registry, manifest
  approval gating, deterministic example Dapp Manifest with local IPFS pinning
  and gateway checks, production PWA, and static documentation site.

## Open work

### Core

- [ ] Decide whether chunking can be disabled on a capable transport.
- [ ] Bound oversized-response publish latency without relying on requester
      timeout.
- [ ] Validate channel claims for chunk support beyond outer event-ID shape.
- [x] Add regressions for superseded reconnect with a busy waiter, default
      manifest signature retrieval, and example manifest acknowledgement.
- [ ] Review remaining high-complexity paths: inbound request dispatch, control
      invocation, WalletConnect receive, EVM metadata decoding, and proxy
      resolution.
- [x] Deduplicate relay-limit/event-building validation across `canSend`,
      `send`, and `prepareEvent` in `core/src/transport/outbound.ts`.
- [ ] Avoid repeated full NIP-59 encrypt+sign passes during `#chunkSize`
      binary search in `core/src/session/chunk-outgoing.ts`.
- [x] Call `unref?.()` on the incoming reconnect timeout timer in
      `core/src/session/reconnect.ts`.

### SDK

- [ ] Decide the trustless CAR proof requirement for manifest leaves.
- [ ] Decide whether the example wallet verifies `evm_manifest` authors or
      documents host policy only.
- [ ] Decide the direct stored NIP-44 mode policy without altering retention-0
      or NIP-46 behavior.
- [ ] Decide whether `EvmAccessManifest` and `evm_manifest` remain long-term and
      whether manifests need a `Resource { link, path }` form.
- [x] Verified `sdk/src/evm/metadata.ts` delegates CBOR decoding to `cborg`
      with `rejectInvalidUtf8: true`, `rejectDuplicateMapKeys: true`, and
      `MAX_METADATA_BYTES = 8_192`.
- [x] Bound CID text length before base36 decoding (varint canonicality
      delegated to `multiformats`) in `sdk/src/ipld/cid.ts`.
- [x] Enforce or clearly surface signature verification when
      `envelope.signatures` is present in `sdk/src/manifest/fetch.ts`.
- [x] Release the stream reader lock in `finally` in `readBounded`
      (`sdk/src/manifest/fetch.ts`).
- [x] Handle missing effective `chainId` explicitly in
      `sdk/src/evm/ercx.ts#evmHandler` instead of throwing unconditionally.
- [x] Verified `wc_sessionExtend` remains symmetric per WalletConnect v2 Sign
      tests (only `wc_sessionUpdate` is wallet-controller-only) in
      `sdk/src/walletconnect/session.ts`.
- [x] Normalize `URIError` in `sdk/src/ipld/blocks.ts#parseRef` and reject
      `bytes.length > maxBytes` before mutating state in `BlockStore.put`.
- [ ] Consider splitting `sdk/src/ui/modal.ts` (515 LOC) flow renderers into
      a helper module.

### Documentation and examples

- [ ] Keep module specifications aligned with source and public API exports.
- [ ] Document host policy for manifest acknowledgement and card display.
- [ ] Keep attached helper/session group research separate until group wire
      requirements are agreed.
- [ ] Keep stealth notifications, CREATE2 escrow, and refund timing as research.
- [ ] Keep CID content-root subpaths unsupported until trustless traversal is
      specified.
- [x] Queue or surface concurrent approval requests in
      `example/wallet/src/main.ts#requestApproval` instead of silently
      auto-rejecting when another session's approval is open.
- [x] Replace the 50 ms polling loop in `waitForInboundSelection` with an
      event-driven wait.
- [x] Stream-bound `fallbackEnvelope` in `example/shared/manifest-preview.ts`
      instead of buffering `response.arrayBuffer()` after checking only
      `content-length`.
- [x] Remove unused manifest path helper imports in
      `example/dapp/src/main.ts` and `example/wallet/src/main.ts`.
- [x] Clarify `session_select` rejection behavior when
      `session_chunk`/`session_chunk_ready` are omitted (including empty
      `methods: []`) in `docs/DAPP-CONNECT.md`.
- [x] Align `session_batch` excluded methods (`wallet_connect`,
      `wallet_disconnect`, `wallet_revokeExecutionPermission`) between
      `docs/DAPP-CONNECT.md` and `docs/lib/ERCX.md`.
- [x] Fix minor doc drift: `Channel` chunk primitives
      (`docs/lib/SHARED.md:37`), `fetchRelayInfo` body-size bound
      (`docs/lib/RELAY-INFO.md`), and `docs/lib/NOSTRCONNECT.md` wording
      (`:4`, `:96`).

## Local verification

```sh
bun run test:core && bun run test:sdk && bun run test:boundary
bun run test:research && bun run check:docs && bun run check:raw
bun run typecheck && bun run build && bun run build:examples
bun run build:site && bun run test:pack && bun run test:relay && bun run test:relay:wc
git diff --check
```

Browser checks use Playwright against `bun run relay`, `bun run dev:dapp`, and
`bun run dev:wallet`. Local signed vectors verify formats, not peer delivery or
interoperability.

## External gates

- [ ] Independent NIP-46 signer (`EXTERNAL_BUNKER_URI`).
- [ ] Independent ERC-X peer for both envelopes (`EXTERNAL_ERCX_URI`).
- [ ] Hosted NIP-42/multi-relay policy and churn (`EXTERNAL_RELAY_URL`,
      `EXTERNAL_RELAYS`).
- [ ] Independent WalletConnect peer (`WC_PROJECT_ID`, `WC_RELAY_URL`).
- [ ] ENSv2 Sepolia/mainnet fixtures.
- [ ] Independent reproduction of manifest root and signature vectors.

## Submission

- [ ] Assign ERC numbers, named authors, and distinct `discussions-to` threads.
- [ ] Finalize `requires`, relative links, and pinned NIP references.
- [ ] Confirm CC0 and EIP-1 formatting.
- [ ] Register `dapp:`/`whisper:` schemes (RFC 7595) and
      `application/vnd.ercx.manifest+cbor` (BCP 13).
- [ ] Review package identifiers while preserving manifest signature domains.
- [ ] Document migration from removed `dapp-connect/ercx` helper exports:
      `ercXUriForSession`, `parseErcXChain`, `ercXSecretBytes`.
