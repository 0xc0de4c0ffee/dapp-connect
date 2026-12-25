# EVM, names, and metadata boundaries

Informative for the [Dapp Connect](../DAPP-CONNECT.md) EVM profile and the
[manifest](../DAPP-MANIFEST.md) identity context. Neither specification grants
permission through names, metadata, ABI, or selected methods.

## EVM profile

EIP-1193 defines the provider interface; EIP-1474 errors and EIP-5792/747
methods retain their formats. The specification defines effective-chain
precedence: request, provider, invitation. `-32602` marks contradictory method
parameters; `4901` marks an effective chain unavailable while connected
elsewhere. `wallet_sendCalls` cannot be nested in `session_batch`. Account
custody, permissions, approvals, and signing remain application-owned.

## Names and identity

DNS names, ENS names (including `.eth`, `.wei`, and `.gwei`), NIP-05 identifiers,
and claimed origins are hints requiring local binding before attribution.
Manifest roots carry no origin or lookup fields. DNS authorities may supply a
default HTTPS origin; ENS-style names do not. `.wei` and `.gwei` are application
naming conventions under ENS registries and do not guarantee issuance or origin.

ENSIP-15 normalization and ENSIP-10 resolution govern names. The SDK ENS reader
uses viem's Universal Resolver and CCIP-Read support, including ENSIP-21.
`addr(60)` is EVM; `addr(1237)` or `nostr` text is a convention. Records and
names never authorize transactions.

## Other metadata

Compiler CBOR trailers and source JSON may corroborate ABI or NatSpec but do not
bind a manifest signer or authorize actions. ERC-7730 clear-signing context must
match signed data. NameSys, IPNS, and additional discovery paths are
application choices.

## Solidity bytecode metadata

Solidity runtime bytecode may end with a CBOR map and two-byte big-endian length.
Decode the length-framed map rather than a fixed prefix. The `ipfs` field holds
a 34-byte `12 20 || sha256 digest` multihash referencing compiler metadata
JSON. `bzzr1` and `bzzr0` are Swarm hashes. Release `solc` versions use three
bytes; prereleases use text. `settings.metadata.bytecodeHash: "none"` omits the
hash and `appendCBOR: false` omits the trailer.

Structural fixture (not compiled bytecode):
`a2646970667358221220` + 32 zero bytes + `64736f6c634300081e0033`. The CBOR map
is 51 bytes with `solc` version `0.8.30`. `readContractMetadata` converts the
`ipfs` multihash to CIDv1 `dag-pb`; a `raw` CID with the same digest names
different bytes. Solidity requires the hash referenced by `ipfs add`, not a
direct SHA-256 of the JSON file. Reproducing compiler settings and comparing
deployed bytecode is a separate source-verification step.

A local `solc 0.8.35` fixture for `Fixture.answer() -> 42` produced a 51-byte
trailer ending `64736f6c63430008230033` and CID
`bafybeicpy7x5m4botlz2flmdfikhlluhihbvac2kumrtan2hzz54klbn64`. The SDK tests
pin that trailer. The SDK does not resolve or traverse Solidity metadata UnixFS
bytes; manifest CID rules do not verify compiler metadata. ABI and metadata
remain untrusted until matched to deployed code.
