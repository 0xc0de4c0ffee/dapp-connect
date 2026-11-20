# Dapp Connect work plan

Target: [Dapp Connect](DAPP-CONNECT.md), [Manifest](DAPP-MANIFEST.md), and
[Integration](INTEGRATION.md). Status: [project status](STATUS.md).
Research: [notes](research/README.md).

## Completed locally

- ERC-X URI parser; NIP-59 (`21059`/`1059`) and direct NIP-44-in-24133
  transport; NIP-11 limit merge; auth-scoped relay pool/scope; secret claim,
  invite expiry, early-request buffering, dedupe, closed controls, reconnect
  verification.
- `dapp://`/`whisper://` ping-confirmed pairing; `web3://` remains pre-draft.
- SDK NIP-46 and WalletConnect subpaths; EVM facades with effective-chain
  resolution; DAG-CBOR/CIDv1 manifest discovery, fetch, signatures, blocks;
  ENSv2 reads via viem.
- Local relay, package, browser, and external-probe harnesses.

## External and submission gates

- [ ] Complete `connect=v1` conformance and independent-peer vectors for both
      envelopes.
- [ ] Run external NIP-46, ERC-X, hosted NIP-42/multi-relay, WalletConnect, and
      ENSv2 checks.
- [ ] Review package/branding identifiers; preserve manifest paths and
      signature domains for CID compatibility.
- [ ] Review the one-way `session_chunk_*` proposal before enabling it.
- [ ] Harden the alpha `session_payload_*` path with external and sizing tests.
- [ ] Register or replace `whisper:`, `ercx-manifest`, and the manifest media
      type; assign ERC numbers and authors.

## Open local gaps

- Stored-wrap reception checks outer expiration in
  `(rumor.created_at, rumor.created_at + retention]`; the draft requires exact
  equality (`transport.ts`, `envelope.ts`).
- Stored-retention send rejects a relay only when its NIP-11 list explicitly
  omits NIP-40; absent relay information proceeds.
- The transport treats any `EOSE` as readiness and does not inspect NIP-67
  `auth` hints or post-readiness `auth-required`/`restricted:` failures.
- `session_connect` claims the secret before normalizing relays, so malformed
  relays consume the invitation.
- Empty reconnect intersection returns a generic error, not `-32002`; channels
  without `createRotation` skip key rotation.
- Malformed `chainId` closes the session instead of returning `-32602`; a wholly
  rejected batch returns `-32603`.
- Pending requests use one shared 256-entry table instead of 256 per direction.
- Batch responses do not normalize an `undefined` handler result, producing an
  item with neither `result` nor `error` (`session-methods.ts`).
- `session_event` is draft-`dapp`-only but core/integration also permit legacy
  `web3`.
- `#inboundInflight` excludes batch and payload-commit work, so reconnect is not
  refused mid-batch. Completed-response IDs are evicted by count.
- Invitations without `expiry` have no protocol deadline; `#channel.ready()` has
  no deadline; oversized responses can be dropped after publish failure.
- `createRotation().apply()` can mutate keys before pool capacity fails; relay
  info is not pruned.
- Manifest fetch accepts caller overrides above the draft's 10 s, 64 KiB
  envelope, and 256 KiB root limits.
- Manifest URL traversal decodes `%5c` to `\` but splits only on `/`, so
  `%2e%2e%5c` reaches fetch; a gateway treating `\` as a separator can traverse.
- Retrieval does not verify signatures or compare a session origin; ENS
  contenthash inclusion proof is not enforced for arbitrary resolvers.
- NIP-44 is encryption only. `nip44` currently requires retention `0`; a
  stored/auth-gated direct-encryption DM mode is not implemented. NIP-59
  `1059` + NIP-40 + NIP-42 is the existing stored path; any direct stored mode
  needs an explicit kind and policy, not a reinterpretation of NIP-44.
- NIP-05 maintainer binding is syntax-checked only; the demo wallet
  acknowledges `evm_manifest` without verification.
- CI runs every verify step except the Playwright UI suite.
- Draft forbids cross-session NIP-42 identity reuse, while the pool shares
  sockets by auth identity. Define the intended rule.
- `NostrConnection.close()` leaves `ready()` pending and does not dispose
  subscriptions; concurrent `RemoteSigner.accept` can close a newer session.

## Missing regression coverage

Undefined single and batch handler results, bigint results, reconnect
reply-publish failure, superseded reconnect with a busy waiter, reconnect during
batch/payload work, pre-claim pairing timeout, manifest signature rejection in
default retrieval, ENS path inclusion, `NostrConnection.close()` readiness,
concurrent `RemoteSigner.accept`, and demo manifest acknowledgement.

## Design decisions

- [ ] Decide whether to retain the SDK `EvmAccessManifest` / `evm_manifest`
      overlay; do not equate acknowledgement with approval.
- [ ] Review parent ENS and contenthash discovery complexity; any reduction is a
      profile change.
- [ ] Test unused declared `blocks` without fetching unknown content.
- [ ] Decide whether a composed manifest entrypoint enforces signature,
      origin, and trusted-context policy.
- [ ] Choose a migration policy for the default `web3` profile.
- [ ] Keep each optional control's schema in one owning specification.

## Validation

```sh
bun run verify
bun run test:relay:go   # optional Go relay
bun run test:external   # opt-in external peers/relays
```
