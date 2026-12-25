# Session transport decisions

Informative for [Dapp Connect](../DAPP-CONNECT.md). NIP-46 and NIP-17 chat are
separate protocols. An invitation selects one envelope before the first event.

## Nostr DM comparison

| Scheme | Event shape | Storage and identity |
|---|---|---|
| NIP-04 | Signed kind `4`; AES-CBC encrypted content | Regular event; public sender and recipient |
| NIP-17 chat | Kind `14` rumor in kind `13` seal and kind `1059` wrap; NIP-44 | Regular wrap with public recipient `p` and one-use wrapper key |
| `connect=v1` direct | Signed kind `24133`; NIP-44 encrypted JSON | Ephemeral kind with pairwise transport keys |
| `connect=v1` wrapped | Kind `24133` rumor, kind `13` seal, wrap `21059` or `1059` | Ephemeral `21059`; stored `1059` with NIP-40 expiration |

NIP-44 defines encryption, not event kinds, retention, or relay authorization.
NIP-59 defines wrapping, not a messaging protocol. Regular events may be stored;
NIP-40 requests expiration but permits persistence. Recipient filters route
events and do not provide access control.

NIP-42 authenticates a client-to-relay connection after an `AUTH` challenge. It
does not authenticate a session peer or authorize an account. Transport keys
remain pairwise; account keys are not used for relay authentication by default.

## Pairing and authority

`dapp://` identifies the EVM provider profile and `whisper://` identifies
pairwise application RPC. Authorities, origins, method hints, and manifests are
peer claims. `Connect` and `Accept` methods are bounded advertisements. The
consumer confirms `Accept.methods` with `session_capabilities` before
activation. `session_select` changes directional method admission only; host
policy and request approval remain separate.

## Deferred ideas

- Connect/Accept `offers`/`wants` with piggybacked selection was rejected
  because it conflates advertisement and admission.
- Self-contained DAG-CBOR or identity-CID invitations require versioned parsing
  and bounds.
- Direct mode reveals the pairwise sender. Gift wraps hide the sender key but
  reveal recipient, time, size, relay choice, and network metadata. Reconnect
  key rotation is not anonymity.
- `whisper:` scheme registration is required before broad deployment.

References: NIP-01, NIP-04, NIP-11, NIP-17, NIP-40, NIP-42, NIP-44, NIP-59,
RFC 6454.
