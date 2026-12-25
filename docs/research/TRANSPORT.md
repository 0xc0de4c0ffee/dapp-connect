# Session transport decisions

Informative for [Dapp Connect](../DAPP-CONNECT.md); standard NIP-46 and NIP-17 chat are separate protocols. The invitation selects one envelope before the first event; no fallback or translation.

## DM comparison and relay behavior

| Scheme | Event shape | Storage and identity |
|---|---|---|
| NIP-04 (legacy, unrecommended) | signed kind `4`; AES-CBC encrypted content and recipient `p` | NIP-01 regular kind; public sender and recipient; not NIP-44 |
| NIP-17 chat | usually unsigned kind `14` rumor inside NIP-59 signed kind `13` seal and signed kind `1059` gift wrap; NIP-44 encryption | NIP-01 regular wrap; public recipient `p` and one-use wrapper signer, sealed author private |
| ERC-X direct | signed kind `24133`; NIP-44-encrypted JSON-RPC | NIP-01 ephemeral kind; public pairwise transport sender and recipient |
| ERC-X wrapped | kind `24133` rumor, kind `13` seal, one-use signed wrap `21059` or `1059` | `21059` ephemeral; `1059` regular with draft-required NIP-40 `expiration` |

NIP-44 defines encryption, **not** a DM kind, retention, or relay authorization; it is not a drop-in replacement for NIP-04. NIP-59 defines wrapping, not a messaging protocol; NIP-17's chat format is not an alternate `connect=v1` envelope. A regular kind is eligible for relay storage, not guaranteed delivery; NIP-40 asks relays to expire/delete but permits indefinite persistence. Ephemeral kinds are not expected to be stored. Recipient `#p` filters are routing, not access control; public relays may serve events to third parties.

NIP-42 authenticates a **client-relay connection** when that relay requires it: the relay issues `AUTH`, the client signs a challenge-and-relay-bound kind `22242` event, and the relay may gate reads or writes on the authenticated key. The AUTH event is not published or queried; it does not authenticate an ERC-X peer, authorize an account, or guarantee that a gift wrap is private to its recipient. Using an account identity for relay AUTH can disclose it; ERC-X transport keys remain pairwise and relay access policy must be assessed per relay. NIP-11 `auth_required` and `restricted_writes` are hints, not delivery promises. [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md), [NIP-04](https://github.com/nostr-protocol/nips/blob/master/04.md), [NIP-11](https://github.com/nostr-protocol/nips/blob/master/11.md), [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md), [NIP-40](https://github.com/nostr-protocol/nips/blob/master/40.md), [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md), [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md), [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md).

## Pairing and authority

`dapp://` is the EVM provider profile; `whisper://` is pairwise application RPC, not Ethereum Whisper/EIP-627. There is no legacy scheme or fallback. Authorities, origins, method hints, and manifests are peer claims, not permission. Connect/Accept `methods` are bounded advertisements; the consumer confirms `Accept.methods` with `session_capabilities` before activation. `session_select` alone changes directional method admission; host policy and per-request approval remain separate. `session_ping` is active liveness and reconnect confirmation. NIP-46, WalletConnect v2, and NIP-47 never fall through to this parser.

## Research only

- Archived Connect/Accept `offers`/`wants` plus piggybacked selection was rejected: it would implicitly grant admission without `session_select`.
- Self-contained DAG-CBOR/identity-CID invitations would need versioned parsing and bounds; encoding a one-use admission secret is not secrecy. Neither is a v1 URI form.
- Direct mode leaks the pairwise sender; gift wraps obscure the sender on the public event but still reveal `p`, time, size, relay choice and IP. Relay AUTH may expose a subscriber. Changing `p` at reconnect is not anonymity; a `route` parameter is not supported.
- `whisper:` is not registered; registration or renaming is required before broad deployment.
