# Integration guide

Status: application composition for `dapp-connect` and `@dapp-connect/sdk`.
The [Dapp Connect draft](DAPP-CONNECT.md) is a target, not a conformance claim.
There is no legacy scheme, profile fallback, or reinterpretation between
standard NIP-46, ERC-X, and WalletConnect.

## 1. URI routing

| URI | Parser | Session | Wire |
|---|---|---|---|
| `bunker://…`, `nostrconnect://…` | `parseConnectionPointer` (`@dapp-connect/sdk/nostrconnect`) | `NostrConnection` + `DappConnect` / `DappConnectWallet` | Direct kind `24133` |
| `dapp://…?connect=v1`, `whisper://…?connect=v1` | `parseConnectorUri` (`dapp-connect/ercx`) | `Transport` + `ErcXDappConnect` / `ErcXDappConnectWallet` | Invite-fixed NIP-59 (`21059`/`1059`) or direct `24133` |
| `wc:…@2?…` | `parseWcUri` (`@dapp-connect/sdk/walletconnect`) | `WalletConnectSession` | WC type 0/1 envelope |

A failed parse or handshake surfaces an error; never retry with another parser
or envelope mode.

## 2. Standard NIP-46

Use the same transport key for a side's `NostrConnection` and `DappConnect` /
`DappConnectWallet`. Keep account signing keys inside handlers.

```ts
import { NostrConnection, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { DappConnect, DappConnectWallet } from '@dapp-connect/sdk/evm';

const signerTransport = new NostrConnection({
  secretKey: signerTransportKey, relays, relayInfo: true,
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
  relays,
  permissions: ['eth_chainId', 'eth_accounts'],
  metadata: { name: 'Example' },
});
await dapp.connect(parseConnectionPointer(uri));
```

- Throw `new Nip46AuthError(url)` inside a handler when user approval is
  required; finish with `wallet.respond(id, result)`.
- Branch on `error instanceof Nip46Error` and `error.code`.
- `DappConnect.request(request, { chainId })` checks `eth_chainId` and throws
  EIP-1193 `4901` on mismatch; `Rpc` forwards `EvmRequestContext` the same way.

## 3. ERC-X core and EVM facades

`dapp-connect/ercx` exposes `Transport` and `Session`; the `wire/`, `transport/`,
`session/`, and `methods/` folders are internal. The SDK facades default to role
`dapp` for `ErcXDappConnect` and `wallet` for `ErcXDappConnectWallet`.

```ts
import { ErcXDappConnect, ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';

let activeChainId = 1;
const dapp = new ErcXDappConnect({
  relays,
  profile: 'dapp',          // default; 'whisper' for application RPC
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
  origin: 'https://app.example',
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
  // context.chainId is checked against bundle.chainId (-32602 on conflict)
  return executeBundle(bundle, context.chainId);
});

await wallet.accept(invite, { origin: 'https://wallet.example' });
await dapp.waitForSession();
await dapp.select(['eth_chainId', 'wallet_sendCalls']);
```

Integration rules (wire details stay in [DAPP-CONNECT](DAPP-CONNECT.md) and
[lib/ERCX](lib/ERCX.md)):

- **Profiles:** `dapp` and `whisper` are fixed by the invitation scheme; SDK
  facades reject opposite invitation directions. Pairing never authenticates a
  claimed `role` or grants account access.
- **Origin disclosure:** `session.state.remoteOrigin` is the peer's claimed
  origin; wallet UI treats origin, authority, and manifest context as peer
  claims unless locally bound.
- **Effective chain (`dapp`):** `request.chainId ?? providerChainId?.() ??
  session.state.chainId`, normalized to minimal hex. Conflicting
  `wallet_sendCalls.chainId` or malformed/conflicting
  `wallet_watchAsset.options.chainId` return `-32602`; `4901` means the
  provider cannot service the chain while connected elsewhere.
- **Method admission:** `select(methods)` sets directional transport
  admission only. Base controls are always available; `session_batch`,
  `session_event` (`dapp` only), and `session_reconnect` are optional and must
  be selected per direction. Unselected calls return `4100`; malformed
  bound-peer controls close the session.
- **Handler results:** must be JSON-serializable; `undefined`/`BigInt` return
  `-32603` (`session_batch` keeps per-item errors). Wholly rejected batches
  return `-32602` without dispatch or close.
- **Chunking:** `requestChunked()` fragments requests explicitly; oversized
  responses chunk automatically when selected. Chunk controls cannot be
  disabled via `optionalControls`; relay sizing uses the agreed intersection.
- **Reconnect:** `await endpoint.reconnect({ relays? })` rotates the transport
  key, updates the transport-key NIP-42 scope when no application `authSigner`
  is configured, confirms with `session_ping`, and keeps selections. See [lib/ERCX](lib/ERCX.md) for bounds and failure behavior.

## 4. Manifest and ENS

Manifest verification stays in `@dapp-connect/sdk/manifest`. Discovery accepts
an explicit CID or relative path only; name resolution (ENS/DNS/NIP-05) is
host-owned through `@dapp-connect/sdk/ens` or application code. The manifest
format is independent of the SDK EVM [`EvmAccessManifest`](lib/EVM.md#41-access-manifest)
overlay; neither grants session or wallet permission.

| Stage | API | Result does not establish |
|---|---|---|
| Location | `discoverManifest` | Availability, integrity, ownership |
| Structure/CID | `fetchManifest` | Signature validity or trusted context |
| Signatures | `verifyManifestSignatures` | Ownership of name/contract |
| Leaf bytes | `ManifestBlockLoader` | ABI correctness or approval |
| Display/use | `buildManifestPresentation` + host | Authorization |

```ts
import { parseConnectorUri } from 'dapp-connect/ercx';
import {
  ManifestBlockLoader,
  buildManifestPresentation,
  createGatewayCidResolver,
  discoverManifest,
  fetchManifest,
  verifyManifestSignatures,
  manifestRootCid,
} from '@dapp-connect/sdk/manifest';

const parsed = parseConnectorUri(invite);
const location = await discoverManifest({
  connectorOrigin: parsed.origin,
  manifest: parsed.manifest,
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

- `loadManifestPresentation` is display-only and performs no signature checks.
- `loadSignedManifestPresentation` verifies every envelope signature against
  the CID-linked root and requires at least one signature. Optional
  `trustedOrigin` requires a matching origin binding; `trustedSigners` requires
  one verified allowlisted signer; `erc1271` is the only chain-state hook.
- Manifest contract `standards` are publisher claims, not compliance proofs.
  Bind application origin/identity and signer, verify linked bytes, and check
  chain, address, method, and approval before programmatic calls.
- `createGatewayCidResolver` verifies direct CID responses only; no content-root
  paths or contenthash proof. DAG-PB/UnixFS and gateway-decoded file bodies fail
  closed.

## 5. Relay pool and diagnostics

- `RelayPool` isolates `SimplePool` sockets by NIP-42 auth identity; share one
  pool across sessions or rely on `sharedRelayPool()`. An application
  `authSigner` receives an isolated scope.
- `subscribeRelays` is the per-relay admission seam: NIP-67 EOSE hints,
  NIP-42 `auth-required:` retry, and CLOSED reasons. Transports await readiness
  and NIP-11 evidence before publishing; never use fixed sleeps.
- Pass `debug: recorder.handler` (`DebugRecorder` from `dapp-connect/shared`)
  only for troubleshooting; diagnostics omit plaintext, keys, secrets,
  addresses, and WC topics.

## 6. SDK UI and local operations

Core package subpaths: `dapp-connect/ercx`, `/pool`, `/relay-info`,
`/relay-subscription`, `/shared`. SDK subpaths: `./evm`, `./manifest`, `./ipld`,
`./connectors`, `./ui`, `./capabilities`, `./ens`, `./identity`, `./catalog`,
`./relays`, `./state`, `./nostrconnect`, `./walletconnect`.

`ConnectModal` hosts separate NIP-46, ERC-X (`ercx`, `ercxAccept`, `ercxWallet`,
`ercxWalletInvite`), and WalletConnect entries. It owns display/QR/paste/focus/
expiry, not accounts or approval; flow labels (`qrHint`, `pasteHint`,
`pasteStatus`, `waiting`) are host-overridable so each step has distinct copy. Browser examples expose only `dapp://` and
`whisper://`; NIP-46 and WalletConnect remain separate SDK modules. `web`/
`memory` state is for application data; plain localStorage MUST NOT hold keys
or one-time secrets in production. Demo composition lives in
`example/shared/ercx-demo.ts` (endpoint options with `relayInfo: true`,
disclosure views, manifest preview input, selection wait, and reconnect
helper, `settings-ui.ts` for structured config/relay allowlist display); both
browser sides and shared demo modules import only declared
`@dapp-connect/sdk/*` subpaths. The wallet example derives its EVM account and
signing key in memory from a WebAuthn PRF passkey; localStorage stores only
credential IDs, addresses, and the theme. Example settings separate runtime
configuration, relay policy/allowlist, and persistence; development registers no
service worker, while production uses per-app cache prefixes and user-approved
updates.

`bun run build:site` emits `dist/index.html` (home with docs links),
`dist/docs/`, `dist/dapp/`, and `dist/wallet/`; relative links fit a GitHub
Pages user or project site, and `.github/workflows/pages.yml` deploys `dist`.
Production/static builds default to public relays (`wss://relay.damus.io/`,
`wss://relay.nostr.net/`, `wss://relay.primal.net/`); set `VITE_NOSTR_RELAYS` or
`VITE_USE_LOCAL_RELAY=1` for a local build. Demo connect/request timeouts
default to 120 s (`VITE_ERCX_CONNECT_TIMEOUT_MS`,
`VITE_ERCX_REQUEST_TIMEOUT_MS`); the QR expiry matches the connect bound.

Local relays (`relay/nostr/`, `relay/walletconnect/`) are in-memory development
fixtures: `bun run relay` (`ws://127.0.0.1:4444/relay`) and `bun run relay:wc`
(`ws://127.0.0.1:4445`). They discard state on shutdown. Browser smoke checks
use Playwright MCP against `bun run relay`, `bun run dev:dapp`, and
`bun run dev:wallet`; `ui-tests/` remains an optional CLI harness with port
overrides `PW_DAPP_PORT`/`PW_WALLET_PORT`. Query live relay NIP-11 policy before
relying on public relays.

```sh
bun run test:core && bun run test:sdk && bun run test:boundary
bun run test:research && bun run check:docs && bun run check:raw
bun run typecheck && bun run build && bun run build:examples
bun run build:site   # dist/: home + rendered docs + /dapp + /wallet
bun run test:pack && bun run test:relay && bun run test:relay:wc
bun run test:relay:go     # optional Go relay fixture
bun run test:external     # opt-in configured independent peers/relays
git diff --check
```

External probes run sequentially: `EXTERNAL_DELAY_MS` (default `2000`) between
checks and `EXTERNAL_TIMEOUT_MS` (default `30000`) per operation. Unset checks
skip; configured failures fail; secrets are not logged. Probe third-party
relays only with permission. Inputs are in `.env.example`; outstanding gates
are in [STATUS](STATUS.md) and [TASK](TASK.md).
