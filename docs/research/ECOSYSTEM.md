# Wallet and application ecosystem

Informative. These profiles do not change the ERC-X wire or grant authority.

## EVM profile

Owns `chainId` context (decimal or `0x`, normalized to EIP-155), effective-chain
precedence (request, provider, invitation; omitted means `1`), chain rejection,
and signing display. Target-chain methods such as
`wallet_switchEthereumChain` retain their own semantics.

Does not own RPC endpoints, balances, nonces, transaction submission, ABI or
manifest data, approval policy, or UI. Those stay with the application/SDK.
Manifest use is separate from transport; see [DAPP-MANIFEST.md](../DAPP-MANIFEST.md).

| Standard | Relationship |
|---|---|
| NIP-46 | standard client/signer RPC over `bunker://`/`nostrconnect://` |
| NIP-47 | separate Lightning wallet protocol |
| WalletConnect v2 / ERC-1328 | separate `wc:` session and CAIP namespaces |
| EIP-1193 | provider interface carried by the EVM profile |
| EIP-2255 | restricted-method permissions, separate from selection |
| EIP-3326 | `wallet_switchEthereumChain` |
| EIP-5792 | wallet call batches; not nested in `session_batch` |
| ERC-7715 | application-owned execution permissions |
| EIP-191 / EIP-712 / ERC-1271 | signing formats and contract validation |
| ERC-7730 / ERC-5267 / ERC-7572 | clear-signing and metadata formats |

The transport carries method names and params. It does not implement wallet
permissions, account discovery, chain management, or signing policy.

## Names and identity

DNS, `.eth`, `.wei`, and `.gwei` are authority hints. A DNS authority defaults
to `https://<authority>`; other names have no implicit origin. A supplied origin
takes precedence and a mismatch is displayed. `.wei`/`.gwei` are application
conventions, not ENS-issued guarantees. A name never authorizes a method,
account, manifest, or signature.

ENSv2 reads use viem's Universal Resolver proxy and respect CCIP-Read and
ENSIP-21; do not hardcode the resolver. `sdk/src/ens.ts` wraps address, text,
reverse, and normalization reads. Records remain hints; policy decides display.
NIP-05 and ENS records are identity references, not transport verification.
`addr(60)` is EVM; `addr(1237)` or `nostr` text is a convention.

## Compiler metadata and manifests

Solidity compiler metadata is separate from the manifest root. A wallet may
inspect a deployed contract's bounded CBOR trailer, retrieve the compiler JSON,
and compare ABI/NatSpec with manifest claims. Proxies, missing trailers, or
unavailable sources mean unknown, not authorization. NameSys, CCIP-Read, CIDv1,
and IPNS are application/SDK choices, not ERC-X wire requirements.
