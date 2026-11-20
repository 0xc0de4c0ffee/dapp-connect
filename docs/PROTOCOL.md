# Protocol overview

[Dapp Connect](DAPP-CONNECT.md) `connect=v1` is the proposed wire specification.
`dapp-connect/ercx` implements explicit `dapp` and `whisper` profiles alongside a
separate pre-draft `web3` profile; see [implementation status](STATUS.md).
Accepting a scheme does not establish full conformance or independent
interoperability. Standard NIP-46 is separate.

## Profiles

| Layer | Standard NIP-46 | Proposed Dapp Connect |
|---|---|---|
| Pairing | `bunker://`, `nostrconnect://` | `dapp://` or reverse `whisper://…?connect=v1` |
| Wire | direct kind `24133` | Invite-selected NIP-59 `21059`/`1059` or direct `24133` |
| Encryption | NIP-44 v2 | NIP-44 v2 (NIP-59 seal or direct) |
| RPC | standard NIP-46 methods | `session_*` plus selected application methods |
| Relays | pointer-selected/switchable | normalized peer-set intersection |
| Envelope | direct only | invite-fixed NIP-59 or direct NIP-44-in-24133 from first event |
| Retention | 0 | `0` = ephemeral/direct; `1..300` = stored NIP-59 seconds |

Both models are pairwise. Standard NIP-46 retains the specification's
client/remote-signer method roles; Dapp Connect permits either peer to call
directionally selected methods. Its `role` values are application labels,
never transport hierarchy.

NIP-44 provides encryption only: no event kind, expiration, storage, or relay
authorization. Stored or authenticated delivery is a NIP-59/NIP-17-style
`1059` gift wrap with NIP-40 expiration and NIP-42 relay authentication.
Dapp Connect's direct mode reuses NIP-46 kind `24133` and is retention `0`.

## No fallback

- Standard NIP-46 pointer parsing accepts only `bunker://` and
  `nostrconnect://`. It does not interpret Dapp Connect invitations.
- Dapp Connect parsing accepts `dapp://` or `whisper://` with `connect=v1`;
  it does not reinterpret NIP-46 links.
- A failed parse or validation MUST NOT switch profiles. Peers must agree on the
  profile before subscribing or publishing.
- WalletConnect (`wc:`) and NIP-47 (`nostr+walletconnect://`) remain separate
  protocols and are never translated into either Nostr profile.

## Boundary

Core owns keys, pairing, relay intersection, envelope, correlation, selection,
reconnect, and cleanup. Applications own accounts, chains, provider policy,
approvals, persistence, RPC, and metadata. WalletConnect and NIP-47 remain
separate.

See [Dapp Connect](./DAPP-CONNECT.md), [module contracts](./SPEC-INDEX.md), and
[integration URI routing](./INTEGRATION.md#1-profile-selection-and-uri-routing).
