# `lib/ens` specification

Status: alpha. SDK/application-only. Not an ERC-X wire requirement.

## Scope

ENSv2 reads for application identity through viem. Manifest discovery does not
call ENS; applications combine ENS records with explicit manifest references.
Namehash, DNS encoding, Universal Resolver ABI, ENSIP-21 batch-gateway, and
CCIP-Read handling come from viem. Core never imports this module.

## API

- `normalizeEnsName(value)`: ENSIP-15 normalization with SDK boundary checks.
- `ensCoinType(chainId)`: ENSIP-11 coin type as `bigint`; chain 1 is `60n`.
- `EnsResolver({ client, cache? })`:
  - `address(name, chainId = 1)` via `getEnsAddress`;
  - `text(name, key)` via `getEnsText`;
  - `reverse(address, chainId = 1)` via `getEnsName`.
- `EnsResolverCache({ ttlMs?, maxEntries?, now? })`: shared TTL/LRU cache with
  in-flight coalescing.

`client` is a viem `PublicClient` for an ENSv2-ready L1 chain (mainnet or
Sepolia). The repository pins viem 2.57.8; ENS resolution starts on Ethereum
for L2 applications. The SDK does not pin a Universal Resolver address; viem
uses the chain definition and handles resolver routing.

## Names and rules

- ENS names include `.eth` and the application conventions `.wei` and `.gwei`.
  `.wei` and `.gwei` identify names and roles within ENS; they do not imply an
  issuer, HTTPS origin, or resolution result.
- An ENS-style authority never supplies an implicit HTTPS origin. A separate
  `origin` is required for a relative manifest path.
- ENS resolution uses hierarchical registries; unmigrated names resolve through
  the v1 mirror.
- A reverse record is not proof. Viem's Universal Resolver path performs the
  forward-address check; display trust remains application policy.
- Records are identity hints and never authorize ERC-X methods, accounts,
  manifests, or signing.

## Caching and transport

The caller owns RPC, proxying, and retry policy. Viem handles EIP-3668
`OffchainLookup` and ENSIP-21 batch gateways. Pass `gatewayUrls` to
`EnsResolver` to configure an application proxy or gateway policy; otherwise
viem uses its local batch gateway.

`EnsResolverCache` is scoped by viem client and gateway configuration, then
keyed by record type, chain/coin type, normalized name, and text key. It caches
hits and misses, evicts expired and least-recently-used entries, coalesces
concurrent loads, and stays in process memory. Cached values are never
authorization.

## Open items

Live ENSv2 Sepolia/mainnet fixtures with a real CCIP-Read transport are deferred.
Write and approval helpers are out of scope.

## References

ENSIP-9, ENSIP-10, ENSIP-11, ENSIP-15, ENSIP-19, ENSIP-21, ENSIP-23, EIP-3668;
viem ENS actions; [names and identity](../research/ECOSYSTEM.md#names-and-identity).
