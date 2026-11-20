# Ethereum stealth addresses (research)

Status: research. No stealth or `stealth=v1` code exists in this repository;
this note records what the defining standards say and does not propose a wire.

## Standards

[ERC-5564](https://eips.ethereum.org/EIPS/eip-5564) is Final. It defines a
non-interactive scheme: a sender derives a fresh address from a published
meta-address and ephemeral key, then emits an on-chain `Announcement` through
the singleton `0x55649E01B5Df198D18D95b5cc5051630cfD45564`. Scheme `1` is
secp256k1 with a one-byte view tag. The meta-address is presented as
`st:eth:0x<spendingPubKey><viewingPubKey>`; `st:` is an address prefix, not a URI.
ERC-5564 defines no query parameters.

[ERC-6538](https://eips.ethereum.org/EIPS/eip-6538) is Final. Its registry at
`0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538` stores meta-addresses per
registrant and `schemeId`, with EIP-712 and optional ERC-1271 signatures. Its
comment syntax adds a colon before the viewing key; ERC-5564 uses concatenation.

[Vitalik's January 2023 guide](https://vitalik.eth.limo/general/2023/01/20/stealth.html)
explains the scheme and its open problems: gas funding without linking,
recovery, and multi-chain operation. [BIP-352](https://github.com/bitcoin/bips/blob/master/bip-0352.mediawiki)
defines Bitcoin silent payments with Bech32m `sp`/`tsp` addresses; it is not an
Ethereum stealth address and does not reference Nostr.

## Nostr payment tags

[NIP-A3](https://github.com/nostr-protocol/nips/blob/master/A3.md) is a draft
`["payto", "<type>", "<address>"]` tag in kind `10133`. Its type list includes
`ethereum` and `bip352`, but the address is opaque. It defines no stealth
derivation and no `stealth` type. [RFC 8905](https://www.rfc-editor.org/rfc/rfc8905.txt)
defines generic `payto://` URIs; its seed registry has no stealth type.

## Findings

- **No standard defines `stealth=v1`** as a URI, query parameter, or Nostr tag.
- **No standard defines a Nostr stealth-payment format.** A `payto` tag is not
  an announcement, proof of control, or recipient notification.
- ERC-5564 discovery is the on-chain `Announcement`. A Nostr channel would be a
  separate proposal, not a substitute.
- ERC-5564/6538 are Final; NIP-A3 is draft.

## Open question

State the product goal first: paying an ERC-5564 meta-address, publishing a
meta-address over Nostr, or sending a private payment notification. Each needs
its own trust and delivery analysis. None follows from `connect=v1` or NIP-40.

## Archive check

A filename search of `archive/` and `docs/`, plus commit subjects, found no
repository-local stealth research. Only this checkout was searched.
