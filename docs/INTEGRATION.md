# Integration guide

Status: application composition for `dapp-connect` and `@dapp-connect/sdk`.
The [Dapp Connect specification](DAPP-CONNECT.md) is the wire authority. NIP-46,
Dapp Connect, and WalletConnect use separate parsers and sessions.

## 1. URI routing

| URI | Parser | Session | Wire |
|---|---|---|---|
| `bunker://…`, `nostrconnect://…` | `parseConnectionPointer` (`@dapp-connect/sdk/nostrconnect`) | `NostrConnection` + `DappConnect` / `DappConnectWallet` | Direct kind `24133` |
| `dapp://…?connect=v1`, `whisper://…?connect=v1` | `parseConnectorUri` (`dapp-connect/ercx`) | `Transport` + `ErcXDappConnect` / `ErcXDappConnectWallet` | Selected NIP-59 (`21059`/`1059`) or direct `24133` |
| `wc:…@2?…` | `parseWcUri` (`@dapp-connect/sdk/walletconnect`) | `WalletConnectSession` | WalletConnect type 0/1 envelope |

A parse failure or handshake error is returned to the caller. A different
parser or envelope is not selected automatically.

## 2. Standard NIP-46

Use the same transport key for a side's `NostrConnection` and its NIP-46
facade. Account signing keys stay in application handlers.

```typescript
import { NostrConnection, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { DappConnect, DappConnectWallet } from '@dapp-connect/sdk/evm';

const walletTransport = new NostrConnection({ secretKey, relays, relayInfo: true });
const wallet = new DappConnectWallet({
  secretKey,
  channel: walletTransport,
  relays,
  pairingTimeoutMs: 30_000,
  requestTimeoutMs: 30_000,
  authTimeoutMs: 30_000,
  secretStore,
});
wallet.handleEvm('eth_chainId', () => '0x1');
wallet.handleEvm('eth_accounts', () => [accountAddress]);
await wallet.accept(parseConnectionPointer(uri));

const clientTransport = new NostrConnection({ secretKey: clientKey, relays });
const dapp = new DappConnect({
  secretKey: clientKey,
  channel: clientTransport,
  relays,
  permissions: ['eth_chainId', 'eth_accounts'],
});
await dapp.connect(parseConnectionPointer(uri));
```

- Throw `new Nip46AuthError(url)` from a handler when authorization is required;
  complete with `wallet.respond(id, result)`.
- Handle `Nip46Error.code` for protocol errors.
- `DappConnect.request(request, { chainId })` checks `eth_chainId` and returns
  EIP-1193 `4901` when the provider chain differs. `Rpc` forwards the same
  `EvmRequestContext`.

## 3. Dapp Connect `connect=v1`

`dapp-connect/ercx` exports `Transport` and `Session`. `ErcXDappConnect`
defaults to role `dapp`; `ErcXDappConnectWallet` defaults to role `wallet`.

```typescript
import { ErcXDappConnect, ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';

const dapp = new ErcXDappConnect({
  relays,
  profile: 'dapp',
  chainId: 1,
  origin: 'https://app.example',
  envelope: 'nip59',
  retention: 60,
  connectTimeoutMs: 120_000,
  requestTimeoutMs: 120_000,
  paddingBytes: 64,
  relayInfo: true,
});
const invite = await dapp.createInvite({
  authority: 'app.wei',
  origin: 'https://app.example',
  manifest: './manifest.cbor',
  expiry: Math.floor(Date.now() / 1_000) + 300,
});

const wallet = new ErcXDappConnectWallet({
  relays,
  chainId: 1,
  providerChainId: () => activeChainId,
  relayInfo: true,
});
wallet.handleEvm('eth_chainId', (_params, context) => context.chainId);
wallet.handleEvm('wallet_sendCalls', async ([bundle], context) => {
  return executeBundle(bundle, context.chainId);
});
await wallet.accept(invite, { origin: 'https://wallet.example' });
await dapp.waitForSession();
await dapp.select(['eth_chainId', 'wallet_sendCalls']);
```

- **Profiles:** invitation schemes map to `dapp` and `whisper`; facade direction
  and URI scheme are validated.
- **Chain:** effective chain is request `chainId`, provider chain, then session
  chain. `wallet_sendCalls` requires a matching chain; `wallet_watchAsset`
  rejects conflicting chains. Invalid or conflicting values return `-32602`;
  `4901` indicates the requested chain is unavailable.
- **Selection:** `select(methods)` admits methods directionally. Base controls
  are always available. `session_batch`, `session_event`, and
  `session_reconnect` are optional and selected per direction. Unselected calls
  return `4100`.
- **Results:** handlers return JSON-serializable values. `undefined` or
  `BigInt` results return `-32603`; rejected batches return `-32602`.
- **Chunking:** `requestChunked()` sends an explicit chunked request. Responses
  that exceed one event are chunked when selected. Chunk controls are required.
- **Reconnect:** `reconnect({ relays? })` rotates the transport key, updates the
  transport-key NIP-42 scope when no application `authSigner` is configured,
  confirms with `session_ping`, and preserves selections.

## 4. Manifest and ENS

Manifest verification lives in `@dapp-connect/sdk/manifest`. Discovery accepts
an explicit CID or relative path; name resolution belongs to the application
through `@dapp-connect/sdk/ens`, DNS, NIP-05, or other policy. The manifest
format is independent of the SDK `EvmAccessManifest` overlay.

| Stage | API | Result |
|---|---|---|
| Locate | `discoverManifest` | CID or origin-bound HTTP location |
| Verify and decode | `fetchManifest`, `fetchManifestCid` | Verified envelope and root |
| Attestations | `verifyManifestSignatures` | Signature status |
| Leaf bytes | `ManifestBlockLoader` | CID-verified bounded block |
| Presentation | `buildManifestPresentation` | Untrusted display context |

- `loadManifestPresentation` is display-only. `loadSignedManifestPresentation`
  verifies every signature, requires at least one valid signature, and supports
  optional `trustedOrigin` and `trustedSigners` checks.
- Manifest contract `standards`, names, icons, ABIs, and `agents` text are
  publisher context. Bind origin, signer, chain, address, method, and approval
  before programmatic use.
- `createGatewayCidResolver` verifies direct CID responses only. It does not
  verify content-root paths or UnixFS proofs.

Identity helpers in `@dapp-connect/sdk/identity` validate `.eth`, `.wei`, and
`.gwei` syntax without network access. `.wei` and `.gwei` are application naming
conventions; they imply no origin or authorization. ENS reads in
`@dapp-connect/sdk/ens` use viem's Universal Resolver and CCIP-Read support.
Local example authorities use `app.wei` and `wallet.gwei`.

## 5. Relays and diagnostics

- `RelayPool` isolates `SimplePool` sockets by NIP-42 auth identity.
  `sharedRelayPool()` provides a shared instance; an application `authSigner`
  receives an isolated scope.
- `subscribeRelays` handles per-relay EOSE hints, NIP-42 `auth-required:`
  retries, and CLOSED reasons. Transports await readiness and NIP-11 evidence
  before publishing.
- Pass `debug: recorder.handler` from `dapp-connect/shared` only for
  diagnostics. Records omit plaintext, keys, secrets, addresses, and
  WalletConnect topics.

## 6. SDK UI and local operation

Core subpaths: `dapp-connect/ercx`, `/pool`, `/relay-info`,
`/relay-subscription`, `/shared`. SDK subpaths: `./evm`, `./manifest`, `./ipld`,
`./connectors`, `./ui`, `./capabilities`, `./ens`, `./identity`, `./catalog`,
`./relays`, `./state`, `./nostrconnect`, `./walletconnect`.

`ConnectModal` renders NIP-46, Dapp Connect (`ercx`, `ercxAccept`, `ercxWallet`,
`ercxWalletInvite`), and WalletConnect entries. It owns display, QR, paste,
focus, and expiry state. Accounts and approval policy remain application code.
`web` and `memory` state helpers store application data; private keys and
one-time secrets stay in memory.

Browser examples:

- `example/dapp/` and `example/wallet/` use only declared SDK entrypoints and
  shared composition helpers in `example/shared/`.
- Example identities are separate: the dapp authority is `app.wei`, the wallet
  authority is `wallet.gwei` for wallet-created invitations, and the simulated
  vault contract is a third application value. The wallet account remains a
  passkey-derived local account. A signing-only wallet may leave the account
  undisclosed while still approving `personal_sign`.
- The wallet derives public account state from a WebAuthn PRF passkey without
  retaining private key material. Unlock exchanges the passkey for the public
  address and immediately discards derived key bytes. Every `personal_sign`,
  `eth_signTypedData_v4`, and `eth_sendTransaction` request prompts for a fresh
  passkey assertion, derives a transient signing key, uses it for that request,
  updates public balance/nonce, and zeroes the transient key. Reads use only the
  public account view. Local storage keeps the theme, relay settings, activity
  history, and passkey labels (credential ID and public address) only; no
  private key, PRF output, or signature material is persisted.
- The wallet keeps a registry of independent sessions. Each session has its own
  transport key, selected methods, relays, approval context, and reconnect
  state. The dashboard lists sessions, selects the active session, and prunes a
  session when the dapp closes it. A dapp session may be removed without
  closing the others; locking the wallet closes all sessions.
- Overview dashboards use equal-height row grids: dapp session/connection and
  requests/manifest align on the same rows; wallet account/connection,
  sessions/inbox, and details/provider align directly.
- The Reference tab combines live stats (local time, time zone, local storage
  usage, last persisted activity, relays, chain, manifest, and session state)
  with specification and standard links. The activity log persists its bounded
  timestamped history in local storage, and Settings shows local time and
  storage usage alongside persisted relay preferences.
- The update banner renders at the top of the page above the header on both
  applications when a new service worker version is available.
- Connection activation waits for the access-manifest approval and balance
  read. The modal shows a waiting-for-approval state while the request is
  pending. Rejecting the manifest cancels the session attempt and leaves the
  dapp dashboard idle rather than showing a connected session.
- Settings separate editable relay configuration, trust policy, allowlist, one
  canonical runtime configuration shape, persistence, and PWA state. Both sides
  can edit 1..8 configured relays, choose the unknown-relay policy
  (`warn`/`deny`/`allow`), toggle localhost support, save to local storage, or
  restore defaults. Saved settings apply to new invitations and connections;
  active sessions keep the relay set they negotiated. Curated public relays and
  localhost are trusted under the default policy; unknown relays are warned and
  rejected relays block connection. Both sides evaluate configured and
  invitation relays with the same policy.
- Shared example helpers own relay trust rows, runtime config, connection
  key/details, local approval context, the deterministic Dapp Manifest builder,
  and the wallet session registry. The dapp and wallet show local and peer
  ephemeral keys, admitted relays, envelope details, authority/origin, and
  request metadata once per surface.
- The example Dapp Manifest is built from the example vault contract and
  methods by `bun run manifest`. It writes the canonical envelope, root, and
  leaf blocks under `example/dapp/public/manifest/` and
  `example/wallet/public/manifest/`. Invitations use the envelope CID by
  default (`VITE_DEMO_MANIFEST` can select another CID or path). The same files
  are copied into both applications so each origin has a static path:
  - dev server: `/manifest/envelope.cbor` and `/manifest/blocks/<cid>`
  - built local site: `/dapp/manifest/...` and `/wallet/manifest/...`
  - GitHub Pages: `/dapp-connect/dapp/manifest/...` and
    `/dapp-connect/wallet/manifest/...`
- Manifest preview verifies a CID envelope and blocks from the configured
  gateway race list: local Kubo `http://127.0.0.1:8080/ipfs/`, Tacit API
  `https://api.tacit.finance/ipfs/`, and Tacit's gateway list
  (`ipfs.filebase.io`, `ipfs.orbitor.dev`, `gateway.pinata.cloud`). If all
  gateways fail, the same envelope CID is verified from the current app's
  static `manifest/envelope.cbor` and root/leaf blocks from
  `manifest/blocks/<cid>`. A relative manifest reference still resolves its
  envelope from the connector origin and its blocks from the origin static
  blocks path. `bun run manifest:pin` stores and pins the envelope, root, and
  leaves through local Kubo API `http://127.0.0.1:5001/api/v0/block/put` and
  `pin/add`; `bun run manifest:check` verifies local and Tacit gateway bytes.
- The SPA navigation stays below the sticky header and becomes a floating bar
  on narrow viewports; top bars remain readable without covering tab controls.
  Generated documentation pages share the same site header navigation and
  sticky nav treatment as the home page.
- Fonts are preloaded and use `font-display: optional`; critical page colors
  are inline in each document before module scripts. First paint stays stable
  without a stylesheet or font swap flash.
- ConnectModal deduplicates and bounds configuration rows, keeps the details
  list collapsed in pairing flows, traps keyboard focus, announces status
  updates, re-enables details after errors, and disconnects if the dialog
  closes while post-connect approval is still pending.
- Session groups for attached helpers or agents are research only: see
  [research/SESSION-GROUPS](research/SESSION-GROUPS.md).
- Example stylesheets are inlined in the document head before module scripts
  with critical background colors, so first paint does not flash unstyled
  content. Responsive breakpoints collapse the two-column overview, settings,
  modal, and approval layouts without overlapping cards or fixed banners.
- Development uses no service worker; production uses per-app cache prefixes
  and user-approved updates.
- Development defaults to the local relay. Production builds default to the
  public relays `wss://relay.damus.io/`, `wss://relay.nostr.net/`, and
  `wss://relay.primal.net/`; override with `VITE_NOSTR_RELAYS` or use
  `VITE_USE_LOCAL_RELAY=1` for a local production build.
- Connect and request timeouts default to 120 seconds
  (`VITE_ERCX_CONNECT_TIMEOUT_MS`, `VITE_ERCX_REQUEST_TIMEOUT_MS`); the QR
  expiry uses the connect bound.

`bun run build:site` writes `dist/index.html`, `dist/docs/`, `dist/dapp/`, and
`dist/wallet/`. Relative links support GitHub Pages user and project sites.
`.github/workflows/pages.yml` deploys `dist` on pushes to `main` or
`dapp-connect`.

Local relays (`tests/relay/nostr/`, `tests/relay/walletconnect/`) are in-memory
development fixtures on `ws://127.0.0.1:4444/relay` and port `4445`. Query relay NIP-11
policy before relying on public relays.

```sh
bun run test:core && bun run test:sdk && bun run test:boundary
bun run test:research && bun run check:docs && bun run check:raw
bun run manifest
bun run typecheck && bun run build && bun run build:examples
bun run build:site && bun run test:pack && bun run test:relay && bun run test:relay:wc
git diff --check
```

External probes use `.env.example`; unset checks are skipped and configured
failures fail the run. See [STATUS](STATUS.md) and [TASK](TASK.md).
