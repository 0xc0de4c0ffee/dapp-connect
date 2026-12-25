# EVM facades and connector

Status: alpha. Normative for `sdk/src/evm/` and the shared EVM codec.

## Scope

The SDK EVM layer provides an EIP-1193 request/result codec, EIP-155 chain and
account validation, dapp and wallet facades for NIP-46 and Dapp Connect, an
ABI-level connector, an optional RPC adapter, manifest helpers, proxy and
metadata readers, and a WalletConnect EVM adapter.

ABI type definitions live in `sdk/src/evm/abi-types.ts`. ABI coding, selectors,
and argument hashing live in `sdk/src/evm/abi-codec.ts` over `viem` with local
type, bounds, and canonical re-encode checks. Manifest EIP-712 digests use
`viem` `hashTypedData`; Solidity metadata CBOR uses strict `cborg` decoding.
Account custody and signing policy remain in wallets and applications.

## Codec

Shared definitions live in `core/src/common/evm.ts`:

- Request: `{ method: /^[A-Za-z][A-Za-z0-9_.]{0,127}$/, params?: array|object }`.
- NIP-46 carries one JSON-string param: `params[0] = JSON.stringify(params)`.
- `assertEvmChainId` requires `0x` plus minimal lowercase hex.
- `assertEvmAccounts` accepts at most 64 `0x` addresses.
- `EvmRequestContext` optionally carries `chainId` for chain-bound bridges.

The ERC-X facade resolves the effective chain as request `chainId`, then
`providerChainId?.()`, then session `chainId`. `wallet_sendCalls` (EIP-5792)
requires a valid matching chain. `wallet_watchAsset` (EIP-747) accepts an absent
`options.chainId` and rejects a conflicting chain. Invalid or conflicting values
return `-32602`; `4901` indicates the effective chain cannot be serviced while
connected elsewhere.

## Facades

- **NIP-46:** `DappConnect` composes `NostrConnectClient` and
  `DappConnectWallet` composes `RemoteSigner`. Requests use standard NIP-46
  methods with one JSON-string parameter and JSON-string result. NIP-46 methods
  such as `ping`, `get_public_key`, `sign_event`, `nostrconnect` helpers, and
  `switch_relays` remain available on the underlying endpoint.
- **Dapp Connect:** `ErcXDappConnect` and `ErcXDappConnectWallet` compose core
  `Session` and `Transport`. Requests use structured params, optional request
  `chainId`, `session_event`, and negotiated `session_*` controls.
- `DappConnectWallet.handleEvm` and both ERC-X `handleEvm` methods register EVM
  handlers with decoded params and handler context. `DappConnect` sends decoded
  requests through `request()` and registers raw NIP-46 handlers through
  `handle()`.
- `DappConnect.request(request, { chainId })` checks `eth_chainId` and throws
  EIP-1193 `4901` on mismatch.
- A facade mismatch is an explicit error; profiles are not translated.

## Access manifest

`EvmAccessManifest` is an SDK-specific function-intent overlay, separate from
the [Dapp Manifest](../DAPP-MANIFEST.md).

| | Dapp Manifest | SDK access manifest |
|---|---|---|
| Root | `ManifestRoot`, CIDv1 `dag-cbor` | `EvmAccessManifest`, canonical JSON |
| CID codec | Envelope `dag-cbor`; root from CID | `raw` |
| Purpose | Application context and linked content | Single-chain function intents and acknowledgement |
| Entry | Explicit CID or relative path | Opt-in `evm_manifest` method |

Neither format grants permission. A dapp manifest does not require an access
manifest exchange, and acknowledging an access manifest does not verify a dapp
manifest signature or name.

```json
{ "v": 1, "chainId": "0x1", "contracts": [{
  "address": "0x…", "name": "USD Coin", "standard": "erc20",
  "abiCid": "b…", "descriptorCid": "b…", "roles": ["holder"],
  "proxy": { "kind": "erc1967", "implementation": "0x…" },
  "functions": [
    { "signature": "balanceOf(address)", "kind": "read" },
    { "signature": "transfer(address,uint256)", "kind": "write", "role": "holder" }
  ] }] }
```

- Bounds: at most 64 contracts, 256 functions per contract, 1,024 total, 16
  standards per contract. Signatures are canonical and selectors are first four
  bytes of Keccak-256. Addresses/selectors are unique. Roles apply to write and
  admin methods. CIDs use base32 canonical text.
- `manifestCid` hashes canonical JSON: addresses are lowercased and each
  function includes its selector, so notation variants produce the same CID.
- `evm_manifest` params are `{ manifest }`. The wallet validates, displays,
  optionally retrieves ABI/descriptor leaves, and returns `{ cid, accepted }`.
  `EvmConnector.announce()` verifies the acknowledgement and retains it as
  `connector.acknowledged`. Acknowledgement does not gate `binding()` or
  `Rpc.sendTransaction()`; applications requiring manifest-bound writes enforce
  that policy.
- ABI JSON and ERC-7730 descriptors are separate CIDs verified before decode.
- Function `returns` is a comma-separated list of types in `abi-types.ts`,
  optionally parenthesized. `Rpc.call(call, returns)` decodes the result when
  provided.

### Methods

SDK helper methods; transaction methods remain wallet-policy controlled.

| Method | Params | Result |
|---|---|---|
| `evm_manifest` | `{ manifest }` | `{ cid, accepted }` |
| `eth_signTypedData_v4` | `[address, payload]` | signature |
| `eth_chainId` | `[]` | hex chain ID |
| `eth_accounts` | `[]` | address list |
| `eth_call` | `[{ from?, to, data, value? }, "latest"]` | raw or decoded value |
| `eth_estimateGas` | `[{ from?, to, data, value? }]` | hex gas |
| `eth_sendTransaction` | transaction object | hash |

Chain context uses `EvmRequestContext`, never fields inside the EIP-1474
transaction object. `Rpc` forwards context to its requester or uses an injected
`EvmSimulator`. A wallet may expose signing methods without read or RPC methods.

### Gas and signing binding

1. Estimate gas with `eth_estimateGas` for write calls.
2. Applications that bind approval separately sign an EIP-712 struct:
   `{ chainId, verifyingContract, selector, argsHash, value, nonce, deadline, manifestCid }`.
3. The signing peer recomputes selector and args from the acknowledged ABI and
   checks the struct before signing. `EvmConnector.binding()` constructs the
   struct; transport and enforcement remain application responsibilities.

## WalletConnect adapter

`WalletConnect.forward` validates EVM chain and request expiry, bounds the
payload, forwards `EvmRequestContext`, and preserves application error codes. It
does not translate WalletConnect requests into NIP-46 or Dapp Connect. CAIP-25
has no contract or function scoping; enforcement remains in the manifest
acknowledgement and wallet policy.

## Bytecode metadata

Runtime bytecode may end with `code || CBOR map || uint16be(CBOR length)`. The
bounded map is decoded with strict `cborg` options. Keys include `ipfs`,
`bzzr1`/`bzzr0`, `solc`, and `experimental`.

- `readContractMetadata(code)` returns metadata or `undefined`; it checks the
  length-framed map and rejects trailing bytes, duplicate keys, and invalid
  UTF-8. It does not fetch metadata.
- `cid` converts Solidity's `ipfs` CIDv0 multihash to a base32 CIDv1 using
  `dag-pb`. It is not a raw-block or Dapp Manifest CID.
- A trailer does not verify metadata, proxies, compiler settings, ABI, or
  deployed source. See [compiler metadata research](../research/ECOSYSTEM.md#solidity-bytecode-metadata).
- `fetchManifest`, `fetchAbi`, and `fetchDescriptor` load bounded JSON through
  `ipld_get`, verify the CID before decoding, and require canonical manifest
  bytes.
- `resolveProxy` uses application-provided readers for bounded ERC-1967,
  UUPS/EIP-1822, ERC-1167, `implementation()`, and `masterCopy()` chains with
  loop detection. Result `kind` distinguishes `erc1967`, `uups`, `erc1167`,
  `implementation`, and `masterCopy`.
- `readEip712Domain` calls ERC-5267 `eip712Domain()` and returns declared fields.

## Errors

Errors include `EVM request/params/method/chain ID/accounts is invalid`,
`EVM manifest … invalid`, `EVM manifest was not accepted`, `EVM call … invalid`,
`EVM estimate is invalid`, `EVM send result is invalid`, and strict ABI decode
errors.

## Security

- Accounts, chains, and approvals are application-owned.
- Do not sign bare calldata hashes without chain, target, nonce, and manifest
  CID context.
- Metadata, ABI, and CIDs are hints; verify multihashes and re-check intent.
