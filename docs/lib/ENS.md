# `lib/ens` specification

Status: alpha. SDK/application-only. Not an ERC-X wire requirement.

## 1. Scope

ENSv2 reads for application identity through viem. Manifest discovery never
calls ENS; hosts may combine this module with explicit manifest references.
The SDK adds no namehash, DNS encoding, Universal Resolver ABI, ENSIP-21
batch-gateway, or CCIP-Read implementation of its own; viem supplies those.
ERC-X core never imports this module.

## 2. API

- `normalizeEnsName(value)` → ENSIP-15 normalization with SDK boundary checks.
- `ensCoinType(chainId)` → ENSIP-11 coin type as `bigint`; chain 1 is `60n`.
- `EnsResolver({ client, cache? })`:
  - `address(name, chainId = 1)` → viem `getEnsAddress`;
  - `text(name, key)` → viem `getEnsText`;
  - `reverse(address, chainId = 1)` → viem `getEnsName`.
- `EnsResolverCache({ ttlMs?, maxEntries?, now? })` → shared TTL/LRU cache with
  in-flight coalescing. Pass one instance to multiple resolvers to share reads.

`client` is a viem `PublicClient` configured with an ENSv2-ready L1 chain
(mainnet or Sepolia). Use viem 2.35.0 or later; this repository pins 2.57.8. ENS
resolution starts on Ethereum even for L2 applications. The SDK does not pin a
Universal Resolver address; viem selects the canonical proxy from the chain
definition and handles resolver routing.

## 3. Rules

- `.eth`, `.wei`, and `.gwei` are authority/identity hints. `.wei` and `.gwei`
  are application conventions, not ENS-issued TLD guarantees. An ENS-style
  authority never implies an HTTPS origin.
- ENSv2 uses hierarchical registries, but read APIs are unchanged. Unmigrated
  names resolve through the v1 mirror.
- A reverse record is not proof. viem's Universal Resolver path performs the
  forward-address check; application display policy still decides what to trust.
- Records are hints, never authorization for ERC-X methods, accounts, manifests,
  or signing.

## 4. Transport and caching

The caller owns RPC, proxying, and retries. Viem performs EIP-3668
`OffchainLookup` and ENSIP-21 batch-gateway handling. Pass `gatewayUrls` to
`EnsResolver` when an application proxy or custom gateway policy is required;
otherwise viem uses its local batch gateway. Do not add a second resolver
implementation in the SDK.

`EnsResolverCache` is scoped by viem client and gateway configuration, then keyed
by record type, chain/coin type, normalized name, and text key. It caches misses
as well as hits. Entries expire after `ttlMs` and are evicted least-recently-used
beyond `maxEntries`; concurrent identical loads share one request. The cache is
process-memory only and is never authorization.

## 5. Open items

- Live ENSv2 Sepolia/mainnet fixtures with a real CCIP-Read transport.
- Optional approval-flow helpers (`normalize` is available; writes are out of
  scope).

## 6. References

ENSIP-9, ENSIP-10, ENSIP-11, ENSIP-15, ENSIP-19, ENSIP-21, ENSIP-23, EIP-3668;
viem ENS actions; [names and identity](../research/ECOSYSTEM.md#names-and-identity).
