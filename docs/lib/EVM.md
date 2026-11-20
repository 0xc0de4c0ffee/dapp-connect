# EVM specification

Status: alpha. Normative.

## 1. Scope

provider request codec, EIP-155 validation, the dapp/wallet facades, and the
ABI-level connector used over standard NIP-46 or ERC-X. SDK `EvmConnector`
owns ABI/manifest context and signing; chain/account/call/transaction RPC is an
opt-in adapter (`Rpc`) with an injectable simulator/interpreter. EVM signing and
account custody stay in wallets; core only connects.

## 2. Codec (`core/src/common/evm.ts`)

- Request: `{ method: /^[A-Za-z][A-Za-z0-9_.]{0,127}$/, params?: array|object }`.
- NIP-46 carries exactly one JSON param: `params[0] = JSON.stringify(params)`.
- `assertEvmChainId`: `0x` + minimal lowercase hex; `assertEvmAccounts`: ≤64
  `0x…40hex` entries.

The ERC-X EVM facade resolves `request.chainId ?? providerChainId?.() ??
session.state.chainId`. Its `wallet_sendCalls`
([EIP-5792](https://eips.ethereum.org/EIPS/eip-5792)) handler requires a valid
matching `chainId`; `wallet_watchAsset`
([EIP-747](https://eips.ethereum.org/EIPS/eip-747)) accepts an absent
`options.chainId` but rejects a different valid chain. Missing/malformed
required values return `-32602`; valid mismatches return `4901`. Chain-switch
methods are governed by their own target-chain semantics. This SDK policy does
not redefine those methods or grant approval.

## 3. Facades

- `DappConnect` composes `NostrConnectClient`; `DappConnectWallet` composes `RemoteSigner`.
- `handleEvm(method, handler)` receives decoded params and returns JSON.
- Both expose `handle()` and correlated request paths; method selection and
  approval remain application policy.

### Remote-wallet session model

NIP-47 is useful precedent for remote-wallet boundaries, but not an EVM wire
protocol. Each NIP-46 or ERC-X EVM session uses connection-specific transport
keys; the wallet owns grants, chains, accounts, limits, approvals, and
revocation; application methods are selected before use; and every response is
correlated. EVM requests remain Ethereum RPC method names over the active
Nostr profile. They MUST NOT use NIP-47 kinds, `nostr+walletconnect://`, millisat
schemas, or a public NWC info event.

## 4. ABI-level connector (pairwise)

The connector accepts a local function-level intent and ABI-encodes it before
sending a standard `eth_*` request:

```json
{ "contract": "0x…", "function": "transfer(address,uint256)",
  "args": ["0x…", "1000"], "value": "0x0", "chainId": "0x1" }
```

### 4.1 Access manifest

`EvmAccessManifest` is an SDK-specific function-intent overlay, not the
[Decentralized Application Manifest](../DAPP-MANIFEST.md):

| | Dapp manifest | SDK access manifest |
|---|---|---|
| Root | `ManifestRoot`, deterministic DAG-CBOR | `EvmAccessManifest`, canonical JSON |
| CID codec | `dag-cbor` | `raw` |
| Purpose | Application context and linked content | Single-chain function intents and acknowledgement |
| Entry | URI / HTTPS / ENS discovery | Opt-in `evm_manifest` application method |

Neither format grants permission. A dapp manifest does not require an access
manifest or an `evm_manifest` exchange; acknowledging the SDK overlay does not
verify a dapp manifest's signatures or origin. Their CIDs are not interchangeable.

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

- Bounds: ≤64 contracts, ≤256 functions/contract, ≤1024 total, canonical
  signatures, `selector = keccak256(signature)[0:4]`, unique addresses/selectors,
  roles only on write/admin, CIDs base36/base32.
- `manifestCid` is the deterministic raw-block CID of the canonical JSON:
  addresses are lowercased and every function includes its derived selector, so
  optional notation cannot change the CID.
- `evm_manifest` params `{ manifest }`; the wallet verifies/display the manifest,
  fetches ABI/descriptor by CID if needed, and replies `{ cid, accepted }`.
  Both sides MUST ack the same CID before any write. An un-acked manifest means
  `eth_sendTransaction`-style blind signing and the UI MUST say so.
- ABI JSON and ERC-7730 descriptors are separate CIDs; multihash is verified
  before decode. A CID is an address, never authorization.
- Function `returns`, when present, is a comma-separated list of the ABI types
  supported by `abi.ts`, optionally wrapped in parentheses. `Rpc.call(call, returns)`
  returns a decoded value array; omitting it preserves the raw `eth_call` result.

### 4.2 Methods

SDK helper methods; the ERC still requires per-session selection. They are not a
wallet baseline:

| Method | Params | Result |
|---|---|---|
| `evm_manifest` | `{manifest}` | `{cid, accepted}` |
| `eth_signTypedData_v4` | `[address,payload]` | signature |

Optional RPC adapter (`Rpc` in `sdk/`); these methods are not provided by a
signing-only wallet unless advertised:

| Method | Params | Result |
|---|---|---|
| `eth_chainId` | `[]` | hex chain id |
| `eth_accounts` | `[]` | address list |
| `eth_call` | `[{from?,to,data,value?}, "latest"]` | raw/decoded value |
| `eth_estimateGas` | `[{from?,to,data,value?}]` | hex gas |
| `eth_sendTransaction` | same tx object | hash |

Chain context is carried by the request `chainId` envelope field, not inside the
EIP-1474 transaction object. The sender provides the manifest/ABI (inline and/or `abiCid`); the receiver acks
the same manifest CID and decodes the **existing** sign requests with it. The
helper computes `selector`, `data`, and `argsHash` locally for display/binding. The
opt-in RPC adapter may use a requester, or inject `EvmSimulator` (for example a
WalletChan-style interpreter) so calls/estimates/sends do not require a remote
RPC proxy. A wallet without an RPC endpoint remains valid.

### 4.3 Gas → sign binding

1. `eth_estimateGas` for writes; show gas + decoded intent.
2. Applications that bind a separate approval sign an **EIP-712 struct**, not a
   bare hash:
   `{chainId, verifyingContract, selector, argsHash, value, nonce, deadline, manifestCid}`.
3. The signing peer recomputes selector/args from the acked ABI and asserts they
   match `argsHash`, `manifestCid`, chain, and target before signing. This prevents
   arg/selector/chain/replay swaps. `EvmConnector.binding()` only builds this
   struct; approval transport and enforcement remain application-owned.

## 5. Compatibility lingo (NIP-46 / ERC-X / WC)

When paired over NIP-46, ERC-X, or WalletConnect, speak that profile's dialect;
the ABI level is an overlay both sides opt into. A profile mismatch is an error,
not a fallback.

| Helper | Layer |
|---|---|
| `Rpc.call(call)` | optional RPC/simulator |
| `Rpc.estimateGas(call)` | optional RPC/simulator |
| `Rpc.sendTransaction(call)` | optional RPC/simulator |
| `EvmConnector.signTypedData(address,payload)` | SDK EVM signing |

WalletConnect requests are forwarded unchanged by the WC adapter; the EVM
connector does not translate them. CAIP-25 has no contract/function scoping;
enforcement lives in the manifest ack + wallet check.

## 6. Bytecode metadata (`getcode.eth` pattern)

Runtime code may end with `code ‖ CBOR map ‖ uint16be(CBOR length)`. Keys:
`ipfs` (CIDv0 multihash), `bzzr1`/`bzzr0`, `solc`, `experimental`. The metadata
JSON contains `output.abi`, `devdoc`, sources, and compiler settings.

- `readContractMetadata(code)` returns `{cid?, swarm?, solc?, experimental?}` or
  `undefined`; bounded, defensive CBOR reader (no `a264` heuristics).
- Coverage: solc ≥0.4.7 by default; absent with `--no-cbor-metadata`, Vyper
  (version only), minimal proxies, hand-written code. Proxy metadata is the
  proxy's, not the implementation's (resolve ERC-1967/1167 where possible).
- IPFS metadata is often unpinned; use Sourcify/Etherscan/4byte fallbacks.
- `*.getcode.eth` is an ERC-3668/ENSIP-10 wildcard resolver returning an
  ERC-1577 contenthash of metadata (`.cbor.`/`.proxy.` variants). It is
  discoverability only: cache by codehash, revalidate against current code.
- ABI/NatSpec are **UI metadata, not safety**; recompilation/proxy resolution is
  required for trust.
- `fetchManifest`, `fetchAbi`, and `fetchDescriptor` load bounded JSON through
  `ipld_get`, verify the CID before UTF-8/JSON decoding, and require canonical
  manifest bytes.
- `resolveProxy` uses application-provided code/call/storage readers to resolve
  bounded ERC-1967/UUPS, canonical ERC-1167, `implementation()`, and
  `masterCopy()` chains with loop detection.
- `readEip712Domain` calls ERC-5267 `eip712Domain()`, strictly decodes its field
  bitmap and values, and returns only fields declared present.

## 7. Errors

`EVM request/params/method/chain ID/accounts is invalid`, `EVM manifest …`
invalid, `EVM manifest was not accepted`, `EVM call …` invalid, `EVM estimate
is invalid`, `EVM send result is invalid`, strict ABI decode errors.

## 8. Security

- Accounts/chains/approvals are application-owned; the codec never authorizes.
- Never sign a bare calldata hash without chain, target, nonce, and manifest CID.
- Metadata/ABI/CIDs are hints; verify multihash and re-check intent.

## 9. Open items

- Metadata pinning policy after proxy resolution remains application-owned.

## 10. References

- EIP-1193, EIP-155, ERC-55, EIP-712, ERC-5267, ERC-7572, ERC-7730;
  Solidity metadata docs; getcode.eth forum post.
