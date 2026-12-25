# Tor relays and relay metadata

Informative note for [Dapp Connect](../DAPP-CONNECT.md). The invitation carries
a relay URL list and uses NIP-11 and NIP-42; relay type is not a wire field.

## Reachability

| Client | `.onion` relay | Notes |
|---|---|---|
| HTTPS browser dapp | Not practical | `ws://` is mixed content and the page cannot configure SOCKS or resolve `.onion` |
| Browser through Tor | `wss://` only | Public CA certificates may be issued for version-3 onion services; Tor already encrypts the circuit |
| Native wallet | `ws://` or `wss://` | Embed Tor or use a system proxy; pass the onion host to SOCKS5 as `DOMAINNAME` |
| CLI | `ws://` or `wss://` | Local Tor SOCKS proxy |

A version-3 onion host is 56 base32 characters plus `.onion`. Web platforms do
not treat `ws://` as a secure context. Both peers use the same relay list and
intersect with relays they can reach. Onion support is a client capability; an
onion-only invitation fails on a client without Tor and does not switch to
clearnet.

## Relay metadata

NIP-11 provides `limitation.auth_required`, `restricted_writes`, numeric limits,
`supported_nips`, `name`, `icon`, `software`, `version`, and
`payment_required`. Payment and subscription flows are outside the session
protocol. `auth_required: false` does not guarantee open access; relays may
still require NIP-42 per connection.

NIP-65 defines read/write markers, NIP-37 defines private storage relays, and
NIP-66 defines monitoring categories. They do not define a NIP-11 relay-type
enum. The specification does not add `role=public|private|pairing`. UI labels
may derive from NIP-11, NIP-42, or NIP-65 and remain server or peer claims.

## Relay list encoding

Invitations use repeated keys (`relays=...&relays=...`), matching form-style
list expansion and `URLSearchParams.getAll`. Semicolon-separated lists are
parser-dependent; comma-separated lists conflict with relay paths. Values are
normalized, sorted, and deduplicated. Default ports are removed and root paths
serialize as `/`.
