# `lib/shared` specification

Status: alpha. Normative.

## 1. Scope

Protocol-neutral contracts, bounds, byte/ID helpers, explicit diagnostics, and the
shared EVM wire codec. NIP-46 wire types live in `sdk/src/nostrconnect/protocol.ts`;
NIP-11 I/O lives in `common/relay-info.ts`.

`common/shared.ts` is a compatibility facade that re-exports the protocol-neutral
contracts and helpers. It performs no I/O and no cryptography; the adjacent
`common/relay-info.ts` performs NIP-11 I/O through the separate
`dapp-connect/relay-info` subpath.

NIP-46 wire types, pointers, metadata parsers, and request/response parsers are
not part of `dapp-connect/shared`; import them from `@dapp-connect/sdk/nostrconnect`.

## 2. Modules

- `contracts.ts`: `ConnectionChannel`, `Requester`, `NostrAuthSigner`, bounds.
- `util.ts`: `randomId`, `clone`, `utf8Size`, `utf8Chars`.
- `debug.ts`: `DebugHandler`, `emitDebug`, `DebugRecorder`.
- `dedupe.ts`: `ReceivedDedupe`, the time-bounded request-ID set used by ERC-X and optional SDK NIP-46.
- `evm.ts`: EIP-1193 request/result codec and account/chain assertions.
- `relay-scope.ts`: auth-scoped reference-counted relay lifecycle (exported
  separately through `dapp-connect/pool`).
- `relay-info.ts`: NIP-11 parsing/fetching (exported separately through
  `dapp-connect/relay-info`).

## 3. Types

- `ConnectionChannel` is the protocol-neutral transport contract: `send`,
  `subscribe`, optional `subscribeOn`, `ready`, and `setRelays`.
- ERC-X adds `setEnvelope` and `createRotation` in `ercx/channel.ts`.
- `Requester` is `{ request({ method, params? }): Promise<unknown> }`; the only
  contract libs use to call a connection.

## 4. Bounds

- `MAX_JSON_BYTES` = 65,536; `MAX_PARAM_BYTES` = 16,384;
  `MAX_URI_LENGTH` = 8,192; 64-hex (`HEX_32`) for pubkeys/keys.
- Relay lists are normalized (ws/wss only, deduplicated, bounded count).

## 5. Security

- Parsers MUST reject malformed or oversized values rather than coercing.
- Metadata is display-only and unauthenticated; it MUST NOT authorize anything.
- The `dapp-connect/shared` facade performs no I/O and no cryptography; relay
  operations in adjacent common modules use their own subpaths.

## 6. Open items

- Capability profile types (per-app method sets) are not defined here yet.

## 7. References

- NIP-46: https://github.com/nostr-protocol/nips/blob/master/46.md
