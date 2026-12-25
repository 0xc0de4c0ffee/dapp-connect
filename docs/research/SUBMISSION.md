# Publication requirements

Neither the [session](../DAPP-CONNECT.md) nor [manifest](../DAPP-MANIFEST.md)
draft is ready for EIP-1 submission. Local tests and [raw vectors](../../tests/fixtures/raw/README.md)
do not establish independent interoperability.

- [ ] Assign separate ERC numbers, named authors and contacts, and distinct
      `discussions-to` threads.
- [ ] Resolve relative links and finalize `requires` after numbering.
- [ ] Pin mutable NIP references and confirm CC0 and EIP-1 formatting.
- [ ] Register or rename `dapp:` and `whisper:` (RFC 7595) and
      `application/vnd.ercx.manifest+cbor` (BCP 13). The drafts define no
      well-known path or ENS text key.
- [ ] Resolve conformance gaps in [STATUS](../STATUS.md) and [TASK](../TASK.md).
- [ ] Independently test chunk transfer, large responses, unsolicited-wrap cost,
      and missing retained chunks.
- [ ] Verify ENS Sepolia/mainnet fixtures, hosted relay auth and retention,
      reconnect tie-breaking under churn, and independent NIP-46, ERC-X, and
      WalletConnect peers.
- [ ] Run local tests, raw vector checks, docs checks, builds, and browser
      flows, then reproduce root CIDs and signatures independently.

Supported envelopes are direct kind `24133`, ephemeral wrap `21059`, and stored
wrap `1059` with NIP-40 expiration. An invitation selects one envelope.
