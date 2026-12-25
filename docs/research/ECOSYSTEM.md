# EVM, names, and metadata boundaries

Informative for the [session](../DAPP-CONNECT.md) EVM profile and [manifest](../DAPP-MANIFEST.md) identity context. Neither draft grants wallet permission through names, metadata, ABI, or selected transport methods.

## EVM profile

EIP-1193 supplies the provider interface; EIP-1474 RPC errors and EIP-5792/747 methods retain their own formats. The draft owns effective-chain precedence (request, provider, invitation); `-32602` is a contradictory method parameter, `4901` is inability to service the effective chain while connected elsewhere. `wallet_sendCalls` cannot be nested in `session_batch`. EIP-2255/ERC-7715 permissions, account custody, approvals and signing stay application-owned. NIP-46, NIP-47 and WalletConnect v2/CAIP are different protocols, not method aliases.

## Names and identity

DNS and ENS authorities, NIP-05, and peer-claimed origins are hints requiring an independent local binding before signer attribution; manifest roots carry no origin or lookup fields. DNS may supply a default HTTPS origin; `.wei`/`.gwei` are application conventions, not ENS-issued guarantees. ENSIP-15 normalization and ENSIP-10 resolution govern names; the current SDK ENSv2 reader uses viem's Universal Resolver/CCIP-Read, including ENSIP-21. `addr(60)` is EVM; `addr(1237)`/`nostr` text is a convention. Neither a record nor a name authorizes a transaction.

## Other metadata

Compiler CBOR trailers and source JSON may corroborate ABI/NatSpec but do not bind a manifest signer or authorize a wallet action; proxies and unavailable sources leave unknown provenance. ERC-7730 clear-signing context must still match signed data. NameSys, IPNS and additional discovery paths are SDK/application choices, not these ERCs' wire requirements.

## Solidity bytecode metadata

Solidity's [metadata specification](https://docs.soliditylang.org/en/latest/metadata.html#encoding-of-the-metadata-hash-in-the-bytecode)
places a CBOR map and its two-byte big-endian length at the end of **runtime**
bytecode by default. Decode the length-framed map, not a fixed `a264` prefix.
Its `ipfs` field holds the 34-byte `12 20 || sha256 digest` multihash of a
CIDv0 reference to compiler metadata JSON; `bzzr1` or older `bzzr0` is a
Swarm hash, not an IPFS CID. Release `solc` versions use three bytes, while
prereleases use text. `settings.metadata.bytecodeHash: "none"` omits the hash;
`appendCBOR: false` (or `--no-cbor-metadata`) omits the trailer itself.

Structural test fixture, **not compiled bytecode or a retrievable file**:
`a2646970667358221220` + 32 zero bytes + `64736f6c634300081e0033`.
The CBOR map is 51 bytes (`0033`), with `solc` version `0.8.30`. The SDK's
`readContractMetadata` converts the `ipfs` multihash to CIDv1 **dag-pb**;
the same digest under `raw` would name a different block. Solidity says the
hash in the CID returned by `ipfs add`, **not** a direct SHA-256 of the JSON
file, must match. Reproducing compiler settings and comparing deployed
bytecode is a separate [source-verification step](https://docs.soliditylang.org/en/latest/metadata.html#usage-for-source-code-verification).
As a compiler cross-check, local `solc 0.8.35 --standard-json` compiling a
single `Fixture.answer() → 42` contract produced a 51-byte trailer ending
`64736f6c63430008230033` and CID
`bafybeicpy7x5m4botlz2flmdfikhlluhihbvac2kumrtan2hzz54klbn64`;
`sdk/tests/evm/metadata.test.ts` pins that trailer. This confirms parsing,
not that the compiler's metadata JSON has been published to IPFS.
The SDK does not resolve this CID or traverse its UnixFS file bytes; its
manifest single-block CID rules do not verify Solidity metadata, and an ABI
from either source remains untrusted until independently matched to deployed code.
