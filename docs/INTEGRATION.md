# Integration Specification

Status: application integration for the current `dapp-connect` and `@dapp-connect/sdk`
entrypoints. The target [Dapp Connect `connect=v1`](DAPP-CONNECT.md) draft is
not fully implemented: `dapp-connect/ercx` now accepts `dapp://` and `whisper://` as
explicit profiles with invite-fixed envelopes and pairing confirmation.
`web3://` remains the separate SDK default for legacy applications and does
not become a draft URI by reinterpretation. Standard NIP-46, ERC-X core, and
WalletConnect remain separate.

For the draft profile, set `profile: 'dapp'` on both the dapp inviter and
wallet consumer; set `profile: 'whisper'` on a wallet/signer inviter and dapp
consumer. The SDK EVM facades reject invitations created or accepted in the
opposite direction. This is local API policy, not authentication of the peer's
claimed `role`. An inviter times out an unanswered pairing confirmation even
without a `waitForSession()` caller; do not reuse the claimed invitation secret.

## 1. Profile Selection and URI Routing

| URI | Parser | Transport / Session | Wire |
|---|---|---|---|
| `bunker://…`, `nostrconnect://…` | `parseConnectionPointer` (`@dapp-connect/sdk/nostrconnect`) | `NostrConnection` + `DappConnect` / `DappConnectWallet` | Direct kind `24133` |
| `dapp://…?connect=v1`, `whisper://…?connect=v1`; legacy `web3://…?connect=v1` | `parseErcXConnectorUri` (`dapp-connect/ercx`) | `ErcXTransport` + `ErcXDappConnect` / `ErcXDappConnectWallet` | Invite-fixed NIP-59 (`21059`/`1059`) or direct `24133` |
| `wc:…@2?…` | `parseWcUri` (`@dapp-connect/sdk/walletconnect`) | `WalletConnectSession` | WC type 0/1 envelope |

A failed parse or handshake MUST surface an error and MUST NOT retry with
another parser or envelope mode.

## 2. Standard NIP-46 (`@dapp-connect/sdk/nostrconnect`, `@dapp-connect/sdk/evm`)

Use the same transport secret key for a side's `NostrConnection` and its
`DappConnect` / `DappConnectWallet` instance. Keep account signing keys inside handlers.

```ts
import { NostrConnection, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { DappConnect, DappConnectWallet } from '@dapp-connect/sdk/evm';

const signerTransport = new NostrConnection({
  secretKey: signerTransportKey,
  relays,
  relayInfo: true,
});
const wallet = new DappConnectWallet({
  secretKey: signerTransportKey,
  channel: signerTransport,
  relays,
  pairingTimeoutMs: 30_000,
  requestTimeoutMs: 30_000,
  authTimeoutMs: 30_000,
  secretStore, // atomic durable claim/release for one-time secrets
});
wallet.handleEvm('eth_chainId', () => '0x1');
wallet.handleEvm('eth_accounts', () => [accountAddress]);
await wallet.accept(parseConnectionPointer(uri));

const clientTransport = new NostrConnection({ secretKey: clientTransportKey, relays });
const dapp = new DappConnect({
  secretKey: clientTransportKey,
  channel: clientTransport,
  permissions: ['eth_chainId', 'eth_accounts'],
  metadata: { name: 'Example' },
});
await dapp.connect(parseConnectionPointer(uri));
```

- Throw `new Nip46AuthError(url)` inside a handler when out-of-band user
  approval is required; finish with `wallet.respond(id, result)`.
- Branch on `error instanceof Nip46Error` and `error.code` for protocol errors.

## 3. Current ERC-X core (`dapp-connect/ercx`, `@dapp-connect/sdk/evm`)

This section composes the current implementation. The example explicitly uses
legacy `web3`; the profile-specific differences below also cover `dapp` and
`whisper`. It is not a second wire specification.

`ErcXDappConnect` (default role `'dapp'`) and `ErcXDappConnectWallet` (default role
`'wallet'`) expose an identical symmetric API over `ErcXTransport` and
`ErcXSession`.

```ts
import { ErcXDappConnect, ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';

let activeChainId = 1;
const dapp = new ErcXDappConnect({
  relays,
  profile: 'web3',          // legacy default; use 'dapp' or 'whisper' for draft profiles
  chainId: 1,
  origin: 'https://app.example',
  envelope: 'nip59',        // or 'nip44' (requires retention: 0)
  retention: 60,            // 0..300 s; 0 = ephemeral kind 21059
  connectTimeoutMs: 30_000,
  requestTimeoutMs: 30_000,
  idleTimeoutMs: 300_000,
  paddingBytes: 64,         // 0..3072 raw bytes
  relayInfo: true,          // or { fetch, timeoutMs }
});

const invite = await dapp.createInvite({
  authority: 'app.eth',
  manifest: './manifest.cbor',
  expiry: Math.floor(Date.now() / 1000) + 300,
});

const wallet = new ErcXDappConnectWallet({
  relays,
  chainId: 1,
  providerChainId: () => activeChainId,
  relayInfo: true,
});
wallet.handleEvm('eth_chainId', (_params, context) => context.chainId);
wallet.handleEvm('wallet_sendCalls', async ([bundle], context) => {
  // context.chainId is already verified against bundle.chainId (4901 on mismatch)
  return executeBundle(bundle, context.chainId);
});

await wallet.accept(invite, { origin: 'https://wallet.example' });
await dapp.waitForSession();
await dapp.select(['eth_chainId', 'wallet_sendCalls']);
```

### Current ERC-X integration rules

One-way [indexed request delivery](./research/SIMPLE-CHUNKS.md) and separate
[recipient-routing research](./research/ROUTING.md) are **not implemented**; use
`session.requestLarge(method, params?, options?)` and selected
`session_payload_*` controls today. These wire identifiers and the `transfer`
field are alpha names; they do not describe an ERC-X payment or manifest.

- **Origin disclosure:** `session.state.remoteOrigin` holds the peer's claimed
  origin (`session_connect.origin` from the peer that sends `session_connect`,
  or the invite URI `origin` for the side that created it). Wallets MUST treat `remoteOrigin`, URI authority, and manifest
  bindings as peer claims unless verified by a trusted local context.
- **Effective chain (`dapp` and legacy `web3` profiles):** `handleEvm` resolves
  `request.chainId ?? providerChainId?.() ?? session.state.chainId`, normalizes
  it to minimal hex, and passes it as `context.chainId`. `wallet_sendCalls`
  fails with `-32602` for a missing or malformed `chainId` and with `4901` for
  a different chain; `wallet_watchAsset` uses the same distinction for its
  optional `options.chainId`.
- **Method admission:** `select(methods)` updates directional transport
  admission (`selectedOutbound` / `selectedInbound`). It never grants wallet
  permissions or signing approval. `remoteCapabilities()` lists peer-advertised
  methods; a feature requiring multiple optional controls is usable only when
  its full control set is selected in each sending direction. There is no
  implicit session-wide optional-feature mode.
- **Control versus application methods:** Base controls (`session_connect`,
  `session_capabilities`, `session_select`, `session_ping`, `session_close`)
  are always available. Legacy `web3` pairs on `session_connect` alone; `dapp`
  and `whisper` also require the confirmation `session_ping` before either side
  dispatches application requests. `session_batch`, `session_event` (`dapp` and
  legacy `web3` only),
  `session_reconnect`, and the `session_payload_*` pair are **optional
  controls**: advertise them via `session_capabilities` and select them per
  direction like application methods before calling `batch()`, `emit()`,
  `reconnect()`, or `requestLarge()`. Unselected calls reply `4100`;
  `optionalControls` in the endpoint/session options narrows what your side
  supports. `capabilities()` lists local app methods + optional controls;
  `remoteCapabilities()` probes the peer.
- **Large requests:** `requestLarge(method, params?, options?)` splits an oversized
  application request into hash-verified `session_payload_part` events and a
  final `session_payload_commit`; the peer replies `missing` indices or
  `{ response }` after reassembly. It is explicit — ordinary `request()` never
  fragments, and the same EVM method/result schema applies. See the
  [optional request-chunking wire](./lib/ERCX-CHUNKING.md) for bounds, caching,
  and replay rules; it adds no private routing, compression, or chunked
  responses.
- **Key rotation:** `await endpoint.reconnect({ relays? })` rotates the
  transport key, updates the `RelayScope` NIP-42 identity, confirms with
  `session_ping` within 5 s, and preserves method selections.

## 4. Decentralized Application Manifest and ENSv2 (`@dapp-connect/sdk/manifest`, `@dapp-connect/sdk/ens`)

Manifest discovery and verification run in the SDK outside transport. The
DAG-CBOR dapp manifest is independent of the SDK EVM connector's
[JSON access-manifest overlay](lib/EVM.md#41-access-manifest); neither is a
session permission grant.

The API stages have separate responsibilities:

| Stage | API / owner | Result does not establish |
|---|---|---|
| Location | `discoverManifest` | Availability, integrity, peer ownership |
| Structure and CID | `fetchManifest` | Signature validity or trusted origin context |
| Signatures | `verifyManifestSignatures` | That the signer owns the claimed origin or contract |
| Leaf content | `ManifestBlockLoader` | ABI correctness for deployed code or approval |
| Presentation and use | Host + `buildManifestPresentation` | Authorization from metadata alone |

Pass the already-decoded `parsedUri.manifest` value to `discoverManifest`.
Inline invitation encoding and piggybacked setup selection remain
[research](research/TRANSPORT.md#research-only), not current SDK/core parsing or session
behavior. Do not feed an experimental form to the `v1` URI parser.
An explicit relative path has no remaining percent escapes after the URI's
single query decode; a present but empty ENS text record fails discovery
instead of falling through to contenthash.
The following is API composition, not a complete clear-signing policy; the
host must treat signature-verification rejection as manifest failure and check
the session-origin and trusted-context binding before presenting metadata as
authenticated. An empty verified-signature list authenticates no signer;
ERC-1271 verification requires an injected chain verifier.

Contract `standards` (for example `erc20`) are bounded publisher claims in the
manifest presentation; they do not prove interface compliance or grant wallet
permissions. Bind the origin/ENS/signer, verify linked ABI/clear-signing bytes,
and check chain, address, method, and approval before programmatic calls.

```ts
import { createPublicClient, http } from 'viem';
import { mainnet } from 'viem/chains';
import { parseErcXConnectorUri } from 'dapp-connect/ercx';
import { EnsResolver, EnsResolverCache } from '@dapp-connect/sdk/ens';
import {
  ManifestBlockLoader,
  buildManifestPresentation,
  createGatewayCidResolver,
  discoverManifest,
  fetchManifest,
  verifyManifestSignatures,
  manifestRootCid,
} from '@dapp-connect/sdk/manifest';

const parsed = parseErcXConnectorUri(invite);
const ensClient = createPublicClient({ chain: mainnet, transport: http(rpcUrl) });
const ens = new EnsResolver({
  client: ensClient,
  cache: new EnsResolverCache({ ttlMs: 300_000, maxEntries: 256 }),
});

const location = await discoverManifest({
  connectorOrigin: parsed.origin,
  manifest: parsed.manifest,
  authority: parsed.authority,
  ens: { textRecord: (name, key) => ens.text(name, key) },
});
const cidResolver = createGatewayCidResolver({ gateway: gatewayUrl });
const fetched = await fetchManifest(location, { cidResolver });
const signatures = await verifyManifestSignatures(
  fetched.envelope,
  manifestRootCid(fetched.root),
);
const loader = new ManifestBlockLoader(fetched.root, { cidResolver });
const presentation = buildManifestPresentation(fetched.root, { loadedBlocks: [] });
```

- `createGatewayCidResolver` verifies direct CID responses only. It rejects
  ENSIP-7 content-root paths: a plain gateway path response cannot prove
  inclusion under the ENS contenthash. Supply a custom trustless UnixFS
  resolver for `ens-contenthash` locations or treat discovery as failed.
- `discoverManifest` selects at most one location and never falls through on
  retrieval or validation failure.
- `ManifestBlockLoader` verifies each block's CID, media type, role limit,
  exact `BlockInfo.size`, and the 8 MiB total fetch budget, coalescing concurrent
  loads of the same CID.
- `presentation.metadata` is always `'unverified'`; clear signing requires a
  verified block, an established binding, and matching chain/address/selector.

## 5. Relay Pool, NIP-42, NIP-11, and Diagnostics

- **Pooling:** `RelayPool` isolates `SimplePool` sockets by NIP-42 auth
  identity. Pass a shared `RelayPool` (or rely on `sharedRelayPool()`) across
  sessions; pass `authSigner` when authenticating with an application key
  (which receives an isolated pool scope).
- **Readiness:** Transports await NIP-11 discovery (when `relayInfo` is set) and
  subscription `EOSE` before publishing handshakes or requests; never insert
  fixed sleeps.
- **Diagnostics:** Pass `debug: recorder.handler` (`DebugRecorder` from
  `dapp-connect/shared`) only when troubleshooting or testing. Diagnostics never
  include plaintext payloads, keys, secrets, addresses, or WC topics.

## 6. SDK UI and local operations

`dapp-connect` exports Dapp Connect transport and relay primitives through `./ercx`,
`./pool`, `./relay-info`, and `./shared`; it never imports the SDK.
`@dapp-connect/sdk` exports application and
optional protocol modules through `./evm`, `./manifest`, `./ipld`,
`./connectors`, `./ui`, `./capabilities`, `./ens`, `./identity`, `./catalog`,
`./relays`, `./state`, `./nostrconnect`, and `./walletconnect`. See
[module contracts](SPEC-INDEX.md) for ownership.

`ConnectModal` hosts separate NIP-46 (`auto`, `invite`, `qr`, `link`), ERC-X
(`ercx`, `ercxAccept`, `ercxWallet`, `ercxWalletInvite`) and WalletConnect
entries. It owns display, QR, paste/scan, focus, and expiry—not accounts,
approval, or WC runtime. Closing before connection cancels pairing; closing
after connection leaves the active session with the host. Set
`profile: 'dapp'` or `profile: 'whisper'` on an ERC-X endpoint before using
the corresponding draft scheme. QR ERC-X connectors require `prepare()` before
`connect()` and accept only their prepared invitation; paste connectors accept
the peer's invitation. `web`/`memory`
storage is for application state; plain localStorage MUST NOT hold keys or
one-time secrets in production. Debug callbacks are opt-in and bounded; omit
them in production.

The local relays (`relay/nostr/`, `relay/walletconnect/`) are in-memory test
fixtures, not production infrastructure. `bun run relay` serves Nostr on
`ws://127.0.0.1:4444/relay`; `bun run relay:wc` serves WC on
`ws://127.0.0.1:4445`. They discard state on shutdown; the Nostr fixture
supports optional NIP-42 write authentication. Query current NIP-11 limits
and read/write policies before relying on any public relay; historical
measurements are not availability guarantees.

```sh
bun run test:core && bun run test:sdk && bun run test:boundary && bun run test:research && bun run check:docs
bun run typecheck && bun run build && bun run build:examples && bun run test:pack
bun run test:relay && bun run test:relay:wc && bun run test:ui
bun run test:relay:go     # optional Go relay fixture
bun run test:external     # opt-in configured independent peers/relays
git diff --check
```

Package tests live in `core/tests/` and `sdk/tests/`; cross-package tests in
`tests/`, browser tests in `ui-tests/`. Playwright defaults to dapp/wallet
ports `5173`/`5174` (`PW_DAPP_PORT`, `PW_WALLET_PORT` override; set
`PW_REUSE_SERVER=1` only for servers you intend to test). External probes use
`.env.example` inputs; unset checks skip, configured failures fail, and secrets
are not logged. Only probe third-party relays with permission. For exact
external coverage and outstanding interoperability gates see [status](STATUS.md)
and [work plan](TASK.md).
