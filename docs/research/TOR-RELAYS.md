# Tor relays and relay metadata (research)

Status: informative. The [session draft](../DAPP-CONNECT.md) already carries a
relay URL list and uses NIP-11/NIP-42. This note records what Tor and NIP-11
actually allow, so no new relay-type field is added.

## Reachability

| Client | `.onion` relay | Notes |
|---|---|---|
| Browser dapp on HTTPS | practically no | `ws://` is mixed content and blocked; the page cannot configure a SOCKS proxy or resolve `.onion` ([RFC 7686](https://www.rfc-editor.org/rfc/rfc7686.html), [WebSockets](https://websockets.spec.whatwg.org/)) |
| Browser routed through Tor | `wss://` only | a public CA may issue a v3 onion certificate ([CA/B SC027v3](https://cabforum.org/2020/02/20/ballot-sc027v3-version-3-onion-certificates)); Tor already encrypts the circuit, so `wss` adds platform compliance, not secrecy |
| Native wallet | `ws://` or `wss://` | embed Arti/Tor or use Orbot; pass the onion name to SOCKS5 as `DOMAINNAME` (`socks5h`), never resolve it locally |
| CLI | same as native | local Tor SOCKS proxy |

A v3 onion host is 56 base32 characters plus `.onion`. Tor provides
end-to-end encryption and authentication to the service, but the web platform
does not treat `ws://` as a secure context. A dapp and wallet therefore use the
same relay list; each intersects it with the relays it can actually reach.
Onion support is implementation capability, not a wire field, and an
onion-only invitation fails on a client without Tor. There is no silent
fallback to clearnet: that would leak the client address.

## Relay metadata and types

NIP-11 already advertises what a session needs at connect time:

- `limitation.auth_required`, `restricted_writes`, and numeric limits
  (`max_message_length`, `max_content_length`, `max_event_tags`, and so on).
- `supported_nips` (for example 42/59), `name`, `icon`, `software`, `version`.
- `payment_required` is a boolean only; NIP-11 defines no payment or
  subscription flow. Payment, subscriptions, and free/paid tiers are out of
  scope for this session protocol.

`auth_required: false` does not mean open access; a relay may still send
`AUTH`, `CLOSED ... auth-required:`, or an `EOSE` `"auth"` hint. The invitation
cannot pre-clear NIP-42, so admission is always confirmed per connection.

There is no standardized public/private/pairing enum:

- NIP-65 relay lists use `read`/`write` markers, not types.
- NIP-37 defines private storage relays (NIP-42-authed, author-only reads).
- NIP-66 uses `clearnet`/`tor`/`i2p`/`loki` for monitoring events, not NIP-11.
- NIP-46 invitations carry relay URLs with no role.

So the draft MUST NOT invent `role=public|private|pairing`. If a UI label is
needed, derive it from NIP-11/NIP-42/NIP-65 and mark it a peer or server claim,
not authorization. "Pairing relay" is prose for a transport candidate, not a
wire type.

## Relay list encoding

The invitation uses repeated keys: `relays=...&relays=...`. That is the
form-style list expansion in [RFC 6570](https://www.rfc-editor.org/rfc/rfc6570/)
and what `URLSearchParams.getAll` returns.

- Semicolon-joined lists are legacy and parser-dependent.
- Comma-joined lists work only if every URL is fully percent-encoded first;
  relay paths may contain commas, so the separator is not self-delimiting.
- A single JSON or base64 value is compact but unreadable and adds a second
  encoding.

Keep repeated keys, collect all values in order, then normalize, sort, and
reject duplicates. Shorten URLs with normalization (no default port; a root path serializes
as `/`) instead of changing the separator.
