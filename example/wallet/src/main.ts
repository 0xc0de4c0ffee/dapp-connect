import '../../shared/example.css';
import type { DemoEvmAccount } from '../../shared/evm-account.ts';
import { DemoWalletCapabilities } from '../../shared/wallet-capabilities.ts';
import { ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';
import {
  demoConfig, DEMO_EVM_METHODS, publicDemoConfig,
} from '../../shared/config.ts';
import {
  createManifestPreviewController,
} from '../../shared/manifest-preview.ts';
import {
  ercXConfigItems, ercXOriginMismatch, type ErcXView,
} from '../../shared/ercx-view.ts';
import {
  ercXDemoOptions, ercXManifestInput, ercXViewFromUri, reconnectDemoSession,
  waitForInboundSelection,
} from '../../shared/ercx-demo.ts';
import { createDemoLogger } from '../../shared/log.ts';
import { initPwa, initSpa } from '../../shared/shell.ts';
import { renderRelayAllowlist, renderRows } from '../../shared/settings-ui.ts';
import { DEMO_LOGO_URI, demoTheme, renderThemeButton } from '../../shared/ui-theme.ts';
import {
  loadPasskeys, loginPasskey, registerPasskey, savePasskey,
} from '../../shared/passkey-wallet.ts';
import {
  ConnectModal,
  RelayPolicy,
  group,
  ercxWallet,
  ercxWalletInvite,
  web,
} from '@dapp-connect/sdk';

const relays = [...demoConfig.nostrRelays];
const relayPolicy = new RelayPolicy({ allowLocalhost: true, unknown: 'warn' });
const qrLogo = DEMO_LOGO_URI;
const capabilities = [...DEMO_EVM_METHODS];
const prefs = web('pairwise-example-wallet');
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const themeValue = document.querySelector<HTMLElement>('#theme-value')!;
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const disconnectButton = document.querySelector<HTMLButtonElement>('#disconnect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const status = document.querySelector<HTMLPreElement>('#status');
const config = document.querySelector<HTMLPreElement>('#config')!;
const configSummary = document.querySelector<HTMLDivElement>('#config-summary')!;
const relayAllowlist = document.querySelector<HTMLDivElement>('#relay-allowlist')!;
const relayStatus = document.querySelector<HTMLPreElement>('#relay-status')!;
const logs = document.querySelector<HTMLDivElement>('#logs')!;
const { append: appendLog, log } = createDemoLogger({
  logs, status, requestState,
  clear: document.querySelector('#clear-logs'),
  count: document.querySelector('#log-count'),
});
const accountEl = document.querySelector<HTMLDivElement>('#account')!;
const chainEl = document.querySelector<HTMLSpanElement>('#chain')!;
const balanceEl = document.querySelector<HTMLSpanElement>('#balance')!;
const passkeyInput = document.querySelector<HTMLInputElement>('#passkey-label')!;
const passkeyList = document.querySelector<HTMLDataListElement>('#passkey-list')!;
const passkeySetup = document.querySelector<HTMLDivElement>('#passkey-setup')!;
const passkeyName = document.querySelector<HTMLElement>('#passkey-name')!;
const passkeyCreateButton = document.querySelector<HTMLButtonElement>('#passkey-create')!;
const passkeyUnlockButton = document.querySelector<HTMLButtonElement>('#passkey-unlock')!;
const passkeyStatus = document.querySelector<HTMLDivElement>('#passkey-status')!;
const copyButton = document.querySelector<HTMLButtonElement>('#copy')!;
const lockButton = document.querySelector<HTMLButtonElement>('#reset')!;
const sessionEl = document.querySelector<HTMLDivElement>('#session')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const permissionsEl = document.querySelector<HTMLDivElement>('#permissions')!;
const accountState = document.querySelector<HTMLSpanElement>('#account-state')!;
const requestCount = document.querySelector<HTMLSpanElement>('#request-count')!;
const requestsEl = document.querySelector<HTMLDivElement>('#requests')!;
const approval = document.querySelector<HTMLDivElement>('#approval')!;
const approvalTitle = document.querySelector<HTMLHeadingElement>('#approval-title')!;
const approvalDetail = document.querySelector<HTMLPreElement>('#approval-detail')!;
const approveButton = document.querySelector<HTMLButtonElement>('#approve')!;
const rejectButton = document.querySelector<HTMLButtonElement>('#reject')!;
let account: DemoEvmAccount | undefined;
let passkeyLabel: string | undefined;
let passkeyBusy = false;
let disconnectActive: (() => Promise<void>) | undefined;
let ercXEndpoint: ErcXDappConnectWallet | undefined;
type ProviderMode = 'read+sign' | 'signing-only';
const SIGNING_ONLY_METHODS = [
  'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4',
] as const;
let theme = prefs.get<'light' | 'dark'>('theme', 'dark');
let ercXView: ErcXView | undefined;
let ercXUri: string | undefined;
let providerMode: ProviderMode = 'read+sign';

const ercXState = document.querySelector<HTMLSpanElement>('#ercx-state')!;
const ercXAuthority = document.querySelector<HTMLElement>('#ercx-authority')!;
const ercXOrigin = document.querySelector<HTMLElement>('#ercx-origin')!;
const ercXMetadata = document.querySelector<HTMLSpanElement>('#ercx-metadata')!;
const ercXMismatch = document.querySelector<HTMLSpanElement>('#ercx-mismatch')!;
const ercXManifestPreview = document.querySelector<HTMLElement>('#ercx-manifest-preview')!;
const previewController = createManifestPreviewController(ercXManifestPreview);
const ercXNote = document.querySelector<HTMLElement>('#ercx-note')!;
const ercXReconnect = document.querySelector<HTMLButtonElement>('#ercx-reconnect')!;
const walletModeButton = document.querySelector<HTMLButtonElement>('#wallet-mode')!;

function ercXDirection(walletId: string): 'initiator' | 'responder' {
  return walletId === 'ercx-wallet-invite' ? 'initiator' : 'responder';
}

function renderProviderMode(): void {
  walletModeButton.textContent = providerMode === 'read+sign'
    ? 'Provider: read + sign'
    : 'Provider: signing only';
  walletModeButton.dataset.mode = providerMode;
  const pill = document.querySelector<HTMLElement>('#provider-pill');
  if (pill) pill.textContent = providerMode === 'read+sign' ? 'read + sign' : 'signing only';
}

function refreshManifestPreview(): Promise<void> {
  const view = ercXView;
  return previewController.refresh(ercXManifestInput(demoConfig, view));
}

function renderErcXControls(): void {
  const view = ercXView;
  ercXState.textContent = view ? 'Active' : 'Idle';
  ercXAuthority.textContent = view?.authority ?? '—';
  ercXOrigin.textContent = view?.origin ?? '(none)';
  ercXMetadata.textContent = view?.manifest
    ? `Manifest hint: ${view.manifest} (unverified).`
    : 'No external metadata.';
  const mismatch = view ? ercXOriginMismatch(view) : undefined;
  ercXMismatch.hidden = !mismatch;
  ercXMismatch.textContent = mismatch ?? '';
  ercXReconnect.disabled = !view || !ercXEndpoint;
  ercXNote.textContent = view
    ? 'Authority, origin, and metadata are display context, not authorization.'
    : 'No session.';
  renderProviderMode();
}

function setErcXView(
  uri: string,
  direction: 'initiator' | 'responder',
  methods?: string[],
  relays?: string[],
): void {
  try {
    ercXUri = uri;
    ercXView = ercXViewFromUri(uri, direction, methods, relays);
    renderConfig();
    renderErcXControls();
    void refreshManifestPreview();
  } catch (error) {
    appendLog(`ERC-X disclosure unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function requireAccount(): DemoEvmAccount {
  if (!account) throw new Error('Unlock a passkey first');
  return account;
}

const walletCapabilities = new DemoWalletCapabilities({
  account: () => requireAccount(),
  chainId: demoConfig.chainId,
  approve: requestApproval,
  onAccountChange: renderAccount,
});

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  renderThemeButton(themeButton, theme === 'dark');
  themeValue.textContent = `${theme === 'dark' ? 'Dark' : 'Light'} (stored locally)`;
  renderConfig();
}

function renderRelays(active = ercXEndpoint?.state.status === 'active'): void {
  const activeRelays = active ? (ercXEndpoint?.session.state.relays ?? [...relays]) : [];
  relayStatus.textContent = `${relays.join(', ')} · ${active ? 'active' : 'idle'}`;
  renderRelayAllowlist(relayAllowlist, relays, activeRelays);
}

function renderPasskeyList(): void {
  passkeyList.replaceChildren();
  for (const [label, saved] of Object.entries(loadPasskeys())) {
    const option = document.createElement('option');
    option.value = label;
    option.label = saved.address ? `${label} — ${saved.address.slice(0, 10)}…` : label;
    passkeyList.append(option);
  }
}

function renderAccount(): void {
  if (!account) {
    accountEl.textContent = 'Locked';
    accountEl.title = '';
    balanceEl.textContent = '—';
    walletChip.textContent = 'Locked';
    accountState.textContent = 'Locked';
    accountState.classList.remove('ok');
    passkeySetup.hidden = false;
    passkeyName.textContent = '—';
    copyButton.disabled = true;
    lockButton.disabled = true;
    connectButton.disabled = true;
    passkeyStatus.textContent = Object.keys(loadPasskeys()).length
      ? 'Saved passkey found. Unlock to load the account.'
      : 'No passkey unlocked.';
    renderConfig();
    return;
  }
  accountEl.textContent = account.address;
  accountEl.title = account.address;
  balanceEl.textContent = `${account.balance().display} ETH`;
  walletChip.textContent = `${account.address.slice(0, 6)}…${account.address.slice(-4)}`;
  accountState.textContent = 'Unlocked';
  accountState.classList.add('ok');
  passkeySetup.hidden = true;
  passkeyName.textContent = passkeyLabel ?? 'Passkey';
  copyButton.disabled = false;
  lockButton.disabled = false;
  connectButton.disabled = false;
  passkeyStatus.textContent = passkeyLabel
    ? `Unlocked: ${passkeyLabel}`
    : 'Passkey unlocked.';
  renderConfig();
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

let cancelApproval: (() => void) | undefined;

function requestApproval(title: string, detail: string): Promise<boolean> {
  if (cancelApproval) return Promise.resolve(false);
  approvalTitle.textContent = title;
  approvalDetail.textContent = detail;
  approval.hidden = false;
  requestCount.textContent = '1 pending';
  requestState.textContent = 'Awaiting approval';
  renderRequest(title, 'Waiting for your decision');
  approveButton.focus();
  return new Promise((resolve) => {
    const finish = (approved: boolean): void => {
      cancelApproval = undefined;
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
    cancelApproval = () => finish(false);
  });
}

function setSessionUi(source: string | undefined, client?: string, permissions?: string[]): void {
  sessionState.textContent = source ? 'Active' : 'Idle';
  disconnectButton.hidden = !source;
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
    requestsEl.textContent = 'No pending requests.';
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
  accountLine.lastElementChild!.textContent = account
    ? `${account.address.slice(0, 10)}…${account.address.slice(-6)}`
    : '—';
  const perms = document.createElement('div');
  perms.className = 'session-line';
  perms.innerHTML = '<span>Permissions</span><span></span>';
  perms.lastElementChild!.textContent = permissions?.length ? permissions.join(', ') : '(none)';
  sessionEl.append(peer, accountLine, perms);
}

function renderConfig(): void {
  const runtime = {
    ...publicDemoConfig(demoConfig),
    transportPubkey: ercXEndpoint?.session.publicKey ?? '(generated on pairing)',
    evmAddress: account?.address ?? null,
    balance: account?.balance().display ?? null,
    nonce: account?.nonce() ?? null,
    passkey: passkeyLabel ?? null,
    activeRelays: ercXEndpoint?.session.state.relays ?? [...relays],
    ercX: {
      envelope: demoConfig.ercxEnvelope,
      retention: demoConfig.ercxRetention,
      connectTimeoutMs: demoConfig.ercxConnectTimeoutMs,
      requestTimeoutMs: demoConfig.ercxRequestTimeoutMs,
      idleTimeoutMs: demoConfig.ercxIdleTimeoutMs,
      compression: 'none',
    },
    relayPolicy: 'known public + localhost; unknown = warn',
    providerMode,
    ercx: ercXView ?? 'not used',
    theme,
  };
  config.textContent = JSON.stringify(runtime, null, 2);
  renderRows(configSummary, [
    { label: 'Relays', value: [...relays].join(', ') },
    { label: 'Envelope', value: `${demoConfig.ercxEnvelope} · retention ${demoConfig.ercxRetention}s` },
    { label: 'Timeouts', value: `${demoConfig.ercxConnectTimeoutMs}ms connect · ${demoConfig.ercxRequestTimeoutMs}ms request` },
    { label: 'Chain', value: demoConfig.chainId },
    { label: 'Contract', value: demoConfig.contract },
    { label: 'Account', value: account?.address ?? 'Locked' },
    { label: 'Passkey', value: passkeyLabel ?? 'none' },
    { label: 'Provider', value: providerMode },
    { label: 'Transport key', value: runtime.transportPubkey },
    { label: 'Active relays', value: runtime.activeRelays.join(', ') },
    { label: 'Theme', value: runtime.theme },
  ]);
  renderRelays();
}

function connectModal(): ConnectModal {
  let ercEndpoint: ErcXDappConnectWallet | undefined;
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnectWallet => {
    const endpoint = new ErcXDappConnectWallet(
      ercXDemoOptions(demoConfig, profile, location.origin),
    );
    if (providerMode === 'read+sign') {
      walletCapabilities.bindErcx(endpoint);
    } else {
      // Signing-only demo: expose no read provider, so selection intersects down
      // to these methods and the dapp must use disclosure metadata for context.
      for (const method of SIGNING_ONLY_METHODS) {
        endpoint.handleEvm(method, (params, context) => walletCapabilities.request({ method, params }, context));
      }
    }
    ercEndpoint = endpoint;
    ercXEndpoint = endpoint;
    return endpoint;
  };
  const groups = group('ERC-X connect=v1', [
    ercxWallet(() => createErcEndpoint('dapp'), {
      name: 'Accept invitation',
      description: 'Accept a dapp:// connect=v1 invitation from a dapp',
    }),
    ercxWalletInvite(() => createErcEndpoint('whisper'), {
      name: 'Create invitation',
      description: 'Create a whisper:// connect=v1 invitation for a dapp',
      authority: requireAccount().address,
      chainId: demoConfig.chainNumber,
      origin: location.origin,
      methods: [...DEMO_EVM_METHODS],
      ...(demoConfig.manifest === undefined ? {} : { manifest: demoConfig.manifest }),
    }),
  ]);
  return new ConnectModal({
    theme: demoTheme(theme),
    title: 'Connect dapp',
    subtitle: 'Choose how to connect the dapp over Nostr.',
    pairingTtlMs: demoConfig.ercxConnectTimeoutMs,
    iconUrl: qrLogo,
    size: 'compact',
    labels: {
      preparing: 'Preparing invitation…',
      connecting: 'Connecting dapp…',
      waiting: 'Waiting for the dapp to connect…',
      qrHint: 'Scan or copy this whisper:// invitation in the dapp.',
      pasteHint: 'Paste the dapp:// invitation from the dapp.',
      pastePlaceholder: 'Paste dapp:// connect=v1 invitation',
      pasteStatus: 'Ready to connect the dapp.',
      config: 'Connection details',
    },
    footer: { text: 'Requests are approved locally in the wallet.' },
    groups,
    config: () => ({
      title: 'Connection config',
      items: [
        { label: 'Nostr relays', value: relays.join(', ') },
        { label: 'Transport key', value: ercEndpoint?.session.publicKey ?? '(generated on pairing)' },
        { label: 'Account', value: requireAccount().address },
        { label: 'Methods', value: capabilities.join(', ') },
        ...ercXConfigItems(ercXView),
      ],
    }),
    qr: { logo: qrLogo, logoSize: 0.2, logoPadding: 0.12, margin: 4 },
    onAction: (action, wallet) => {
      if (wallet.kind === 'ercx' && action.uri) {
        setErcXView(action.uri, ercXDirection(wallet.id));
      }
    },
    onConnect: (input, wallet) => {
      if (wallet.kind === 'ercx' && input) {
        setErcXView(input, ercXDirection(wallet.id));
      }
    },
    onConnected: async (_result, wallet) => {
      if (wallet.kind !== 'ercx') return;
      const endpoint = ercEndpoint;
      if (!endpoint) throw new Error('ERC-X endpoint is unavailable');
      const direction = ercXDirection(wallet.id);
      const selected = await waitForInboundSelection(endpoint);
      const state = endpoint.session.state;
      if (ercXUri) setErcXView(ercXUri, direction, selected, state.relays);
      renderRelays(true);
      disconnectActive = () => endpoint.close();
      setSessionUi('ERC-X', state.remotePubkey, selected);
      log(
        `Paired over ERC-X (${direction}).\n` +
        `Authority: ${ercXView?.authority ?? '(unknown)'}\n` +
        `Origin: ${ercXView?.origin ?? '(none)'}\n` +
        `Relays: ${state.relays.join(', ')}\n` +
        `Methods: ${selected.join(', ') || '(awaiting peer selection)'} (transport selection only)`,
      );
    },
    onError: (error) => { log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`); },
  });
}

function clearSession(): void {
  cancelApproval?.();
  const disconnect = disconnectActive;
  disconnectActive = undefined;
  void disconnect?.().catch((error) => appendLog(
    `Disconnect cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
  ));
  ercXView = undefined;
  ercXUri = undefined;
  ercXEndpoint = undefined;
  renderConfig();
  renderErcXControls();
  void refreshManifestPreview();
  setSessionUi(undefined);
}

function lockWallet(): void {
  clearSession();
  account = undefined;
  passkeyLabel = undefined;
  renderAccount();
  log('Wallet locked.');
}

function setPasskeyBusy(busy: boolean): void {
  passkeyBusy = busy;
  passkeyCreateButton.disabled = busy;
  passkeyUnlockButton.disabled = busy;
}

function applyPasskeyAccount(next: DemoEvmAccount, label: string, message: string): void {
  clearSession();
  account = next;
  passkeyLabel = label;
  passkeyInput.value = label;
  renderPasskeyList();
  renderAccount();
  log(`${message}\nAccount: ${next.address}`);
}

connectButton.addEventListener('click', () => {
  if (!account) {
    log('Unlock a passkey first.');
    return;
  }
  if (ercXEndpoint?.state.status === 'active') {
    log('Wallet is already paired. Lock or disconnect first.');
    return;
  }
  for (const warning of relayPolicy.assert(relays).warnings) appendLog(warning);
  connectModal().open();
});

passkeyCreateButton.addEventListener('click', async () => {
  if (passkeyBusy) return;
  const label = passkeyInput.value.trim();
  setPasskeyBusy(true);
  try {
    if (!label) throw new Error('Enter a passkey label');
    if (loadPasskeys()[label]) throw new Error('A passkey with this label already exists');
    log('Creating passkey…');
    const result = await registerPasskey(label);
    savePasskey(label, {
      credentialId: result.credentialId,
      ...(result.address ? { address: result.address } : {}),
    });
    renderPasskeyList();
    if (result.account && result.address) {
      applyPasskeyAccount(result.account, label, 'Passkey created.');
    } else {
      renderAccount();
      log('Passkey created. Click Unlock to derive the account.');
    }
  } catch (error) {
    log(`Passkey creation failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    setPasskeyBusy(false);
  }
});

passkeyUnlockButton.addEventListener('click', async () => {
  if (passkeyBusy) return;
  const requestedLabel = passkeyInput.value.trim();
  const saved = requestedLabel ? loadPasskeys()[requestedLabel] : undefined;
  setPasskeyBusy(true);
  try {
    log('Requesting passkey assertion…');
    const result = await loginPasskey({
      ...(requestedLabel ? { label: requestedLabel } : {}),
      ...(saved ? { credentialId: saved.credentialId } : {}),
    });
    const label = requestedLabel || `wallet-${result.address.slice(2, 6)}`;
    savePasskey(label, { credentialId: result.credentialId, address: result.address });
    applyPasskeyAccount(result.account, label, 'Passkey unlocked.');
  } catch (error) {
    log(`Passkey unlock failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    setPasskeyBusy(false);
  }
});

copyButton.addEventListener('click', () => {
  const current = account;
  if (!current) return;
  void navigator.clipboard?.writeText(current.address).then(() => {
    log(`Copied address.\n${current.address}`);
  }).catch((error) => { log(`Copy failed: ${error instanceof Error ? error.message : String(error)}`); });
});

disconnectButton.addEventListener('click', () => {
  clearSession();
  log('Disconnected the active dapp. Account stays unlocked.');
});

ercXReconnect.addEventListener('click', async () => {
  if (!ercXEndpoint || !ercXView) return;
  const direction = ercXView.direction;
  ercXReconnect.disabled = true;
  try {
    const state = await reconnectDemoSession(ercXEndpoint);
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
  renderConfig();
  appendLog(`Wallet provider mode: ${providerMode}. Applies to new ERC-X sessions.`);
});

lockButton.addEventListener('click', () => lockWallet());
themeButton.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  prefs.set('theme', theme);
  applyTheme();
  appendLog(`Theme: ${theme}`);
});

function initWallet(): void {
  chainEl.textContent = `Chain ${demoConfig.chainId}`;
  renderPasskeyList();
  const labels = Object.keys(loadPasskeys());
  if (labels.length && !labels.includes(passkeyInput.value.trim())) passkeyInput.value = labels[0]!;
  clearSession();
  renderAccount();
  log('Wallet locked. Create or unlock a passkey.');
}

applyTheme();
initWallet();
initSpa();
initPwa('dapp-connect-wallet');
