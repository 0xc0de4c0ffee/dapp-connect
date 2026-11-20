import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey, NostrConnectPeer } from '@dapp-connect/sdk/nostrconnect';
import { DemoEvmAccount } from '../../shared/evm-account.ts';
import { walletConnectWallet } from '../../shared/wc-local.ts';
import { DemoWalletCapabilities } from '../../shared/wallet-capabilities.ts';
import { ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';
import {
  demoConfig, DEMO_EVM_METHODS, DEMO_PERMISSIONS, publicDemoConfig,
} from '../../shared/config.ts';
import {
  manifestPreviewSummary, previewDemoManifest,
} from '../../shared/manifest-preview.ts';
import {
  ercXConfigItems, ercXOriginMismatch, type ErcXView,
} from '../../shared/ercx-view.ts';
import { createDemoLogger } from '../../shared/log.ts';
import {
  ConnectModal,
  RelayPolicy,
  persist,
  group,
  darkTheme,
  auto,
  invite,
  ercxDisclosure,
  ercxWallet,
  ercxWalletInvite,
  walletConnect,
  lightTheme,
  web,
} from '@dapp-connect/sdk';

const relay = demoConfig.nostrRelayUrl;
const relayPolicy = new RelayPolicy({ allowLocalhost: true, unknown: 'warn' });
const qrLogo = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="16" fill="#0f172a"/>' +
  '<path d="M18 32h28M32 18v28" stroke="#60a5fa" stroke-width="6" stroke-linecap="round"/>' +
  '</svg>',
)}`;
const capabilities = [...DEMO_PERMISSIONS];
const prefs = web('dapp-connect-demo');
const sessions = persist<SavedWallet>(prefs, 'wallet-session', 1);
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const status = document.querySelector<HTMLPreElement>('#status');
const config = document.querySelector<HTMLPreElement>('#config')!;
const relayStatus = document.querySelector<HTMLPreElement>('#relay-status')!;
const logs = document.querySelector<HTMLPreElement>('#logs')!;
const { append: appendLog, log } = createDemoLogger({ logs, status, requestState });
const accountEl = document.querySelector<HTMLDivElement>('#account')!;
const chainEl = document.querySelector<HTMLSpanElement>('#chain')!;
const balanceEl = document.querySelector<HTMLSpanElement>('#balance')!;
const sessionEl = document.querySelector<HTMLDivElement>('#session')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const permissionsEl = document.querySelector<HTMLDivElement>('#permissions')!;
const disconnectButton = document.querySelector<HTMLButtonElement>('#disconnect')!;
const requestCount = document.querySelector<HTMLSpanElement>('#request-count')!;
const requestsEl = document.querySelector<HTMLDivElement>('#requests')!;
const approval = document.querySelector<HTMLDivElement>('#approval')!;
const approvalTitle = document.querySelector<HTMLHeadingElement>('#approval-title')!;
const approvalDetail = document.querySelector<HTMLPreElement>('#approval-detail')!;
const approveButton = document.querySelector<HTMLButtonElement>('#approve')!;
const rejectButton = document.querySelector<HTMLButtonElement>('#reject')!;
let peer: NostrConnectPeer | undefined;
let userKey = generateSecretKey();
let account = new DemoEvmAccount(userKey);
let currentKeyHex: string | undefined;
let currentUri: string | undefined;
let pendingUri: string | undefined;
let disconnectActive: (() => Promise<void>) | undefined;
let ercXEndpoint: ErcXDappConnectWallet | undefined;
type ProviderMode = 'read+sign' | 'signing-only';
const SIGNING_ONLY_METHODS = [
  'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4',
] as const;
interface SavedWallet { peerKey: string; userKey: string; uri: string }
let theme = prefs.get<'light' | 'dark'>('theme', 'dark');
let ercXView: ErcXView | undefined;
let ercXUri: string | undefined;
let providerMode: ProviderMode = 'read+sign';

const ercXPanel = document.createElement('section');
ercXPanel.className = 'panel';
ercXPanel.style.marginBottom = '20px';
ercXPanel.innerHTML = `
  <div class="card-head">
    <div><h2>ERC-X session</h2><div class="subhead">Reconnect control, provider mode, and disclosure context. Metadata is not authorization.</div></div>
    <span class="pill" id="ercx-state">Idle</span>
  </div>
  <div class="session-grid">
    <div><span>Authority</span><strong id="ercx-authority">—</strong></div>
    <div><span>Origin</span><strong id="ercx-origin">—</strong></div>
  </div>
  <div class="chips" style="margin-top:10px">
    <span class="chip" id="ercx-metadata">External metadata: none — nothing fetched or trusted.</span>
    <span class="chip" id="ercx-mismatch" hidden></span>
  </div>
  <div class="subhead" id="ercx-manifest-preview" hidden></div>
  <div class="card-head" style="margin-bottom:0">
    <span class="subhead" id="ercx-note">No ERC-X session.</span>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="wallet-mode" type="button">Provider: read + sign</button>
      <button id="ercx-reconnect" type="button" disabled>Reconnect ERC-X</button>
    </div>
  </div>`;
document.querySelector('main')!.prepend(ercXPanel);
const ercXState = document.querySelector<HTMLSpanElement>('#ercx-state')!;
const ercXAuthority = document.querySelector<HTMLElement>('#ercx-authority')!;
const ercXOrigin = document.querySelector<HTMLElement>('#ercx-origin')!;
const ercXMetadata = document.querySelector<HTMLSpanElement>('#ercx-metadata')!;
const ercXMismatch = document.querySelector<HTMLSpanElement>('#ercx-mismatch')!;
const ercXManifestPreview = document.querySelector<HTMLElement>('#ercx-manifest-preview')!;
const ercXNote = document.querySelector<HTMLElement>('#ercx-note')!;
const ercXReconnect = document.querySelector<HTMLButtonElement>('#ercx-reconnect')!;
const walletModeButton = document.querySelector<HTMLButtonElement>('#wallet-mode')!;
let manifestPreviewToken = 0;

function ercXDirection(walletId: string): 'initiator' | 'responder' {
  return walletId === 'ercx-wallet-invite' ? 'initiator' : 'responder';
}

function renderProviderMode(): void {
  walletModeButton.textContent = providerMode === 'read+sign'
    ? 'Provider: read + sign'
    : 'Provider: signing only';
  walletModeButton.dataset.mode = providerMode;
}

async function refreshManifestPreview(): Promise<void> {
  const token = ++manifestPreviewToken;
  const view = ercXView;
  if (!view?.manifest) {
    ercXManifestPreview.hidden = true;
    ercXManifestPreview.textContent = '';
    return;
  }
  ercXManifestPreview.hidden = false;
  ercXManifestPreview.textContent = 'Manifest preview: loading…';
  try {
    const presentation = await previewDemoManifest({
      manifest: view.manifest,
      authority: view.authority,
      ...(view.origin === undefined ? {} : { origin: view.origin }),
      ...(demoConfig.manifestGateway === undefined
        ? {}
        : { gateway: demoConfig.manifestGateway }),
    });
    if (token !== manifestPreviewToken) return;
    ercXManifestPreview.textContent = manifestPreviewSummary(presentation);
  } catch (error) {
    if (token !== manifestPreviewToken) return;
    ercXManifestPreview.textContent =
      `Manifest preview unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function renderErcXControls(): void {
  const view = ercXView;
  ercXState.textContent = view ? 'Active' : 'Idle';
  ercXAuthority.textContent = view?.authority ?? '—';
  ercXOrigin.textContent = view?.origin ?? '(none)';
  ercXMetadata.textContent = view?.manifest
    ? `Unverified metadata: ${view.manifest} — not fetched, display context only.`
    : 'External metadata: none — nothing fetched or trusted.';
  const mismatch = view ? ercXOriginMismatch(view) : undefined;
  ercXMismatch.hidden = !mismatch;
  ercXMismatch.textContent = mismatch ?? '';
  ercXReconnect.disabled = !view || !ercXEndpoint;
  ercXNote.textContent = view
    ? 'Authority, origin, and metadata are display context. Transport keys authenticate the session; they do not grant account authority.'
    : 'No ERC-X session.';
  renderProviderMode();
}

function setErcXView(
  uri: string,
  direction: 'initiator' | 'responder',
  methods?: string[],
  relays?: string[],
): void {
  try {
    const info = ercxDisclosure(uri, direction);
    ercXUri = uri;
    ercXView = {
      direction,
      role: info.role,
      authority: info.authority,
      chainId: info.chainId,
      ...(info.origin === undefined ? {} : { origin: info.origin }),
      ...(info.manifest === undefined ? {} : { manifest: info.manifest }),
      relays: relays ?? info.relays,
      methods: methods ?? info.methods,
    };
    renderConfig(peer);
    renderErcXControls();
    void refreshManifestPreview();
  } catch (error) {
    appendLog(`ERC-X disclosure unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function refreshErcXSelection(
  endpoint: ErcXDappConnectWallet,
  direction: 'initiator' | 'responder',
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const selected = endpoint.session.selectedInbound;
    if (selected.length) {
      if (ercXUri) setErcXView(ercXUri, direction, selected, endpoint.session.state.relays);
      setSessionUi('ERC-X', endpoint.session.state.remotePubkey, selected);
      appendLog(`ERC-X selected methods: ${selected.join(', ')} (transport selection only)`);
      return;
    }
    if (endpoint.state.status !== 'active') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const walletCapabilities = new DemoWalletCapabilities({
  account: () => account,
  chainId: demoConfig.chainId,
  approve: requestApproval,
  onAccountChange: renderAccount,
});

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  themeButton.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  renderConfig(peer);
}

function renderRelays(active?: 'nostr' | 'wc'): void {
  relayStatus.textContent = `Nostr  ${demoConfig.nostrRelayUrl}  ${active === 'nostr' ? 'ACTIVE' : 'idle'}\nWC     ${demoConfig.walletConnectRelayUrl}  ${active === 'wc' ? 'ACTIVE' : 'idle'} (${demoConfig.walletConnectMode})`;
}

function renderAccount(): void {
  accountEl.textContent = `${account.address.slice(0, 10)}…${account.address.slice(-8)}`;
  accountEl.title = account.address;
  balanceEl.textContent = `${account.balance().display} ETH`;
  walletChip.textContent = `${account.address.slice(0, 6)}…${account.address.slice(-4)}`;
  renderConfig(peer);
}

function renderRequest(title: string, detail: string): void {
  requestsEl.className = '';
  requestsEl.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = title;
  const span = document.createElement('span');
  span.textContent = detail;
  const row = document.createElement('div');
  row.className = 'session-line';
  row.append(strong, span);
  requestsEl.append(row);
}

function requestApproval(title: string, detail: string): Promise<boolean> {
  approvalTitle.textContent = title;
  approvalDetail.textContent = detail;
  approval.hidden = false;
  requestCount.textContent = '1 pending';
  requestState.textContent = 'Awaiting approval';
  renderRequest(title, 'Waiting for your decision');
  approveButton.focus();
  return new Promise((resolve) => {
    const finish = (approved: boolean): void => {
      approval.hidden = true;
      requestCount.textContent = '0 pending';
      requestState.textContent = approved ? 'Approved' : 'Rejected';
      renderRequest(title, approved ? 'Approved locally' : 'Rejected locally');
      approveButton.onclick = null;
      rejectButton.onclick = null;
      resolve(approved);
    };
    approveButton.onclick = () => finish(true);
    rejectButton.onclick = () => finish(false);
  });
}

function setSessionUi(source: string | undefined, client?: string, permissions?: string[]): void {
  sessionState.textContent = source ?? 'Idle';
  disconnectButton.disabled = !source;
  connectButton.hidden = Boolean(source);
  permissionsEl.replaceChildren();
  for (const permission of permissions ?? []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = permission;
    permissionsEl.append(chip);
  }
  if (!source) {
    sessionEl.className = 'empty';
    sessionEl.textContent = 'No dapp paired yet.';
    requestsEl.className = 'empty';
    requestsEl.textContent = 'Signatures and transactions wait here for your local approval.';
    requestCount.textContent = '0 pending';
    return;
  }
  sessionEl.className = '';
  sessionEl.innerHTML = '';
  const peer = document.createElement('div');
  peer.className = 'session-line';
  peer.innerHTML = '<span>Peer</span><span></span>';
  peer.lastElementChild!.textContent = client ? `${client.slice(0, 12)}…` : source;
  const accountLine = document.createElement('div');
  accountLine.className = 'session-line';
  accountLine.innerHTML = '<span>Account</span><span></span>';
  accountLine.lastElementChild!.textContent = `${account.address.slice(0, 10)}…${account.address.slice(-6)}`;
  const perms = document.createElement('div');
  perms.className = 'session-line';
  perms.innerHTML = '<span>Permissions</span><span></span>';
  perms.lastElementChild!.textContent = permissions?.length ? permissions.join(', ') : '(none)';
  sessionEl.append(peer, accountLine, perms);
}

function persistWalletSession(): void {
  const uri = currentUri ?? pendingUri;
  if (currentKeyHex && uri) {
    sessions.save({ peerKey: currentKeyHex, userKey: bytesToHex(userKey), uri });
  }
}

function renderConfig(current?: NostrConnectPeer): void {
  config.textContent = JSON.stringify({
    ...publicDemoConfig(demoConfig),
    transportPubkey: current?.publicKey ?? '(generated on connect)',
    userPubkey: getPublicKey(userKey),
    evmAddress: account.address,
    balance: account.balance().display,
    nonce: account.nonce(),
    activeRelays: current?.relays ?? [relay],
    pairing: current?.pairing ?? 'signer',
    standardNip46: { envelope: 'direct', compression: 'none' },
    ercX: {
      envelope: demoConfig.ercxEnvelope,
      retention: demoConfig.ercxRetention,
      idleTimeoutMs: demoConfig.ercxIdleTimeoutMs,
      compression: 'none',
    },
    relayPolicy: 'known public + localhost; unknown = warn',
    providerMode,
    ercx: ercXView ?? 'not used',
    theme,
  }, null, 2);
  renderRelays();
}

function connectModal(): ConnectModal {
  const wcProvider = walletConnectWallet({
    caipChainId: demoConfig.caipChainId,
    onLog: appendLog,
    account: () => account.address,
    capabilities: walletCapabilities,
  });
  let ercEndpoint: ErcXDappConnectWallet | undefined;
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnectWallet => {
    const endpoint = new ErcXDappConnectWallet({
      relays: [relay], profile, chainId: demoConfig.chainNumber, origin: location.origin,
      envelope: demoConfig.ercxEnvelope,
      retention: demoConfig.ercxRetention,
      idleTimeoutMs: demoConfig.ercxIdleTimeoutMs,
    });
    if (providerMode === 'read+sign') {
      walletCapabilities.bindErcx(endpoint);
    } else {
      // Signing-only demo: expose no read provider, so selection intersects down
      // to these methods and the dapp must use disclosure metadata for context.
      for (const method of SIGNING_ONLY_METHODS) {
        endpoint.handleEvm(method, (params) => walletCapabilities.request({ method, params }));
      }
    }
    ercEndpoint = endpoint;
    ercXEndpoint = endpoint;
    return endpoint;
  };
  const groups = group('Pair', [
    ercxWallet(() => createErcEndpoint('dapp'), {
      name: 'ERC-X link',
      description: 'Paste a dapp:// connect=v1 invitation',
    }),
    ercxWalletInvite(() => createErcEndpoint('whisper'), {
      name: 'ERC-X invite',
      description: 'Create a whisper:// connect=v1 invitation for a dapp',
      authority: account.address,
      chainId: demoConfig.chainNumber,
      origin: location.origin,
      methods: [...DEMO_EVM_METHODS],
      ...(demoConfig.manifest === undefined ? {} : { manifest: demoConfig.manifest }),
    }),
    auto(createWalletPeer, {
      name: 'Scan or paste link',
      description: 'Nostr Connect or Bunker link',
    }),
    invite(createWalletPeer),
    walletConnect(wcProvider, {
      metadata: { name: 'Dapp Connect wallet demo', url: location.origin },
      relayUrl: demoConfig.walletConnectRelayUrl,
      ...(demoConfig.walletConnectProjectId ? { projectId: demoConfig.walletConnectProjectId } : {}),
      chains: [demoConfig.caipChainId],
    }, {
      input: 'paste',
      description: 'Paste or scan a wc: v2 pairing URI',
    }),
  ]);
  return new ConnectModal({
    theme: theme === 'dark' ? darkTheme() : lightTheme(),
    title: 'Pair a dapp',
    subtitle: 'Scan, paste, or create an invite. Every request waits for your approval.',
    iconUrl: qrLogo,
    size: 'compact',
    footer: { text: 'Lumen Wallet demo · keys stay in this page' },
    groups,
    config: () => ({
      title: 'Wallet config',
      items: [
        { label: 'Relay', value: relay },
        { label: 'WC relay', value: demoConfig.walletConnectRelayUrl },
        { label: 'WC mode', value: demoConfig.walletConnectMode },
        { label: 'Transport', value: peer?.publicKey ?? '(generated on connect)' },
        { label: 'Account', value: account.address },
        { label: 'Capabilities', value: capabilities.join(', ') },
        ...ercXConfigItems(ercXView),
      ],
    }),
    qr: { logo: qrLogo, logoSize: 0.2, logoPadding: 0.12, margin: 4 },
    onAction: (action, wallet) => {
      if (action.uri) { currentUri = action.uri; persistWalletSession(); }
      if (wallet.kind === 'ercx' && action.uri) {
        setErcXView(action.uri, ercXDirection(wallet.id));
      }
    },
    onConnect: (input, wallet) => {
      if (input) pendingUri = input;
      if (wallet.kind === 'ercx' && input) {
        setErcXView(input, ercXDirection(wallet.id));
      }
    },
    onConnected: (result, wallet) => {
      if (wallet.kind === 'ercx') {
        const endpoint = ercEndpoint;
        if (!endpoint) throw new Error('ERC-X endpoint is unavailable');
        const direction = ercXDirection(wallet.id);
        const state = endpoint.session.state;
        const selected = endpoint.session.selectedInbound;
        if (ercXUri) setErcXView(ercXUri, direction, selected, state.relays);
        void refreshErcXSelection(endpoint, direction);
        renderRelays('nostr');
        disconnectActive = () => endpoint.close();
        currentUri = undefined;
        pendingUri = undefined;
        setSessionUi('ERC-X', state.remotePubkey, selected);
        log(
          `Paired over ERC-X (${direction}).\n` +
          `Authority: ${ercXView?.authority ?? '(unknown)'}\n` +
          `Origin: ${ercXView?.origin ?? '(none)'}\n` +
          `Relays: ${state.relays.join(', ')}\n` +
          `Methods: ${selected.join(', ') || '(awaiting peer selection)'} (transport selection only)`,
        );
        return;
      }
      if (wallet.kind === 'walletconnect') {
        const session = result as { accounts?: string[]; chainId?: string };
        setSessionUi('WalletConnect', undefined, []);
        log(`Connected via WalletConnect.\nChain: ${session.chainId ?? 'unknown'}\nAccounts: ${(session.accounts ?? []).join(', ')}`);
        renderRelays('wc');
        disconnectActive = () => wcProvider.disconnect();
        currentUri = undefined;
        pendingUri = undefined;
        appendLog(`WalletConnect session active via ${demoConfig.walletConnectMode}`);
        return;
      }
      renderRelays('nostr');
      disconnectActive = undefined;
      const state = peer?.state;
      if (state) {
        prefs.set('lastClient', state.clientPubkey);
        setSessionUi('Nostr Connect', state.clientPubkey, state.permissions);
        currentUri = currentUri ?? pendingUri;
        persistWalletSession();
        pendingUri = undefined;
        log(`Paired with dapp.\nPeer: ${state.clientPubkey}\nPermissions: ${state.permissions.join(', ') || '(none)'}`);
      }
    },
    onError: (error) => { log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`); },
  });
}

function createWalletPeer(secretKey = generateSecretKey(), accountKey = userKey): NostrConnectPeer {
  peer?.close();
  userKey = accountKey;
  account = new DemoEvmAccount(userKey);
  currentKeyHex = bytesToHex(secretKey);
  const relayVerdict = relayPolicy.assert([relay]);
  for (const warning of relayVerdict.warnings) appendLog(warning);
  const p = new NostrConnectPeer({ pairing: 'signer', relays: [relay], secretKey });
  walletCapabilities.bind(p, userKey);
  peer = p;
  renderConfig(p);
  appendLog(`Generated signer key ${p.publicKey.slice(0, 12)}… on connect`);
  return p;
}

function reset(clearPersisted = true): void {
  const disconnect = disconnectActive;
  disconnectActive = undefined;
  void disconnect?.().catch((error) => appendLog(
    `Disconnect cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
  ));
  peer?.close();
  peer = undefined;
  if (clearPersisted) sessions.clear();
  currentKeyHex = undefined;
  currentUri = undefined;
  pendingUri = undefined;
  ercXView = undefined;
  ercXUri = undefined;
  ercXEndpoint = undefined;
  userKey = generateSecretKey();
  account = new DemoEvmAccount(userKey);
  chainEl.textContent = `Chain ${demoConfig.chainId}`;
  renderAccount();
  renderErcXControls();
  setSessionUi(undefined);
  log(`Wallet ready.\nAccount: ${account.address}\nKeys are generated when a pairing starts.`);
}

connectButton.addEventListener('click', () => {
  if (peer?.state?.status === 'active') {
    log('Wallet is already paired. Create new wallet keys to start a fresh session.');
    return;
  }
  reset();
  connectModal().open();
});


document.querySelector('#copy')!.addEventListener('click', () => {
  void navigator.clipboard?.writeText(account.address).then(() => {
    log(`Copied account address.\n${account.address}`);
  }).catch((error) => { log(`Copy failed: ${error instanceof Error ? error.message : String(error)}`); });
});

disconnectButton.addEventListener('click', () => {
  const disconnect = disconnectActive;
  disconnectActive = undefined;
  void disconnect?.().catch((error) => appendLog(
    `Disconnect cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
  ));
  peer?.close();
  peer = undefined;
  currentUri = undefined;
  pendingUri = undefined;
  ercXView = undefined;
  ercXUri = undefined;
  ercXEndpoint = undefined;
  sessions.clear();
  renderConfig();
  renderErcXControls();
  void refreshManifestPreview();
  setSessionUi(undefined);
  log('Disconnected the active dapp. Your account keys are unchanged.');
});

ercXReconnect.addEventListener('click', async () => {
  if (!ercXEndpoint || !ercXView) return;
  const direction = ercXView.direction;
  ercXReconnect.disabled = true;
  try {
    await ercXEndpoint.select([...ercXEndpoint.selectedOutbound, 'session_reconnect']);
    const state = await ercXEndpoint.reconnect();
    if (ercXUri) {
      setErcXView(
        ercXUri,
        direction,
        ercXEndpoint.session.selectedInbound,
        state.relays,
      );
    }
    setSessionUi('ERC-X', state.remotePubkey, ercXEndpoint.session.selectedInbound);
    log(`ERC-X reconnect succeeded.\nRelays: ${state.relays.join(', ')}`);
  } catch (error) {
    log(`ERC-X reconnect failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    renderErcXControls();
  }
});

walletModeButton.addEventListener('click', () => {
  providerMode = providerMode === 'read+sign' ? 'signing-only' : 'read+sign';
  renderProviderMode();
  renderConfig(peer);
  appendLog(`Wallet provider mode: ${providerMode}. Applies to new ERC-X sessions.`);
});

document.querySelector('#reset')!.addEventListener('click', () => reset());
themeButton.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  prefs.set('theme', theme);
  applyTheme();
  appendLog(`Theme: ${theme}`);
});

async function restoreWallet(): Promise<void> {
  const saved = sessions.load();
  if (!saved) return;
  try {
    const restored = createWalletPeer(hexToBytes(saved.peerKey), hexToBytes(saved.userKey));
    currentUri = saved.uri;
    appendLog('Restoring last wallet session…');
    const state = await restored.connect(saved.uri);
    renderAccount();
    setSessionUi('Restored', state.clientPubkey, state.permissions);
    log(`Restored session with ${state.clientPubkey}\nAccount: ${account.address}\nPermissions: ${state.permissions.join(', ') || '(none)'}`);
  } catch (error) {
    appendLog(`Wallet restore failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

applyTheme();
reset(false);
void restoreWallet();
