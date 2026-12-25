# Two-ERC publication gates

Neither the [session](../DAPP-CONNECT.md) nor [manifest](../DAPP-MANIFEST.md) draft is ready for EIP-1 submission; local tests and [raw vectors](../raw/README.md) do not prove interoperability.

- [ ] Assign separate ERC numbers, named authors/contacts, and distinct `discussions-to` threads; resolve relative links and final `requires` after numbering.
- [ ] Pin mutable NIP references/versions, confirm CC0 license reference and EIP-1 formatting.
- [ ] Register or rename `dapp:`/`whisper:` (RFC 7595) and `application/vnd.ercx.manifest+cbor` (BCP 13); the draft defines no well-known path or ENS text key.
- [ ] Resolve core/SDK conformance gaps in [STATUS](../STATUS.md) and [TASK](../TASK.md), including remaining errors and reconnect/relay edge behavior.
- [ ] Independently test `session_chunk`/`session_chunk_ready`, including large
      responses, unsolicited-wrap costs, and missing retained chunks; core
      performs one bounded stored-ID lookup at the descriptor deadline.
- [ ] Check live ENS Sepolia/mainnet fixtures, hosted relay auth/retention, reconnect tie-breaking under churn, and independent NIP-46/ERC-X/WalletConnect peers.
- [ ] Run local core/SDK/boundary/research/build/relay checks, `check:raw`, docs/link/JSON/BCP-14 checks, and Playwright MCP browser flows; independently reproduce the exact-byte root CID/signatures in each draft and obtain negative vectors for implemented methods.

The supported draft envelopes remain direct ephemeral kind `24133`, ephemeral wrap `21059`, or regular wrap `1059` with NIP-40 expiration. There is no tag-only route, NIP-17 chat profile, or fallback. An invitation fixes one envelope from the first event.
