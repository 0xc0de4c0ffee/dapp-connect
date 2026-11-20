# ERC submission checklist

Status: not ready for EIP-1 submission. The
[Dapp Connect draft](../DAPP-CONNECT.md) is the target; local tests do not
establish independent interoperability.

## Required

- [ ] Assign an ERC number.
- [ ] Replace `author: contributors` with real names and contacts.
- [ ] Add a specific `discussions-to` thread.
- [ ] Use the repository-local CC0 `/LICENSE` link in the submitted copy.
- [ ] Confirm the final `requires` list.
- [ ] Separate the manifest companion into its own numbered ERC/profile or mark
      it non-normative.
- [ ] Pin mutable NIP references or state an explicit version.
- [ ] Confirm the abstract and specification claim no authorization from keys,
      names, origins, manifests, ABIs, or capabilities.

## Provisional identifiers

| Name | Use | Action |
|---|---|---|
| `whisper:` | pairwise application RPC | register under RFC 7595 or rename |
| `ercx-manifest` | HTTPS discovery path | register under RFC 8615 or rename |
| `application/vnd.ercx.manifest+cbor` | manifest media type | register under BCP 13 or use a registered type |
| `ercx:manifest` | ENS text key | keep as profile convention unless an ENSIP is pursued |

## Blockers

1. Manifest is repository-local, not independently numbered.
2. Well-known, media-type, and `whisper` registrations are unresolved.
3. Live ENSv2 Sepolia/mainnet fixtures are incomplete.
4. Independent NIP-46, ERC-X, WalletConnect, and hosted NIP-42 peers/relays are
   unverified.
5. Reconnect tie-breaking needs external multi-client stress testing.

## Envelope retention

No tag-only routing profile. NIP-59 uses `21059` at retention `0` or stored
`1059` for `1..300` seconds; direct NIP-44 uses `24133` at retention `0`. The
invitation fixes one mode including the first handshake. There is no fallback.

## Before submitting

- [ ] Run `bun run verify`.
- [ ] Run docs/link/JSON/BCP-14/vector checks.
- [ ] Recheck the manifest root CID and signatures against the text.
- [ ] Confirm every implemented method has a negative test.
- [ ] Confirm NIP-46, ERC-X, WalletConnect, and NIP-47 are described separately.
