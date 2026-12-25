# Shared core helpers

Status: alpha. Normative for protocol-neutral core helpers.

## Scope

`dapp-connect/shared` exports protocol-neutral contracts, bounds, byte and ID
helpers, diagnostics, dedupe, and the shared EVM wire codec. It performs no I/O
and no cryptography. NIP-46 parsers live in `@dapp-connect/sdk/nostrconnect`.
NIP-11 I/O uses the separate `dapp-connect/relay-info` subpath.

## Modules

- `contracts.ts`: `ConnectionChannel`, `Requester`, `NostrAuthSigner`, limits.
- `util.ts`: `randomId`, `clone`, `utf8Size`, `utf8Chars`.
- `debug.ts`: `DebugHandler`, `emitDebug`, `DebugRecorder`.
- `dedupe.ts`: `ReceivedDedupe`, a time-bounded request-ID set.
- `evm.ts`: EIP-1193 request/result codec, chain/account assertions,
  `EvmRequester`, `EvmRequestContext`, and `EvmHandlerContext`.
- `pool.ts`: `RelayPool` and `RelayScope` (subpath `dapp-connect/pool`).
- `relay-info.ts`: NIP-11 parsing and fetching (subpath
  `dapp-connect/relay-info`).
- `relay-subscription.ts`: owned per-relay subscription seam (subpath
  `dapp-connect/relay-subscription` and package root).

## Contracts

- `ConnectionChannel`: `send`, `subscribe`, optional `subscribeOn`, `ready`,
  and `setRelays`.
- `Requester`: `{ request({ method, params?, chainId? }): Promise<unknown> }`.
- `EvmRequester`: `request(request, context?: EvmRequestContext)`. The optional
  context carries `chainId` for chain-bound bridges.
- `EvmHandlerContext`: handler `id`, `method`, and optional effective `chainId`.

ERC-X extends the channel contract with `setEnvelope`, `createRotation`,
optional `canSend`, `prepareEvent`, `publishPrepared`, and `queryStored` in
`core/src/transport/channel.ts`.

## Bounds

`MAX_JSON_BYTES = 65,536`, `MAX_PARAM_BYTES = 16,384`, `MAX_URI_LENGTH =
8,192`, and `HEX_32` for 32-byte hex keys. Relay lists are normalized and
deduplicated by the protocol layers.

## Security

Parsers reject malformed or oversized values. Metadata is display context and
does not authorize actions. Shared helpers do not perform relay I/O or key
handling.
