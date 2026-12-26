import { DemoEvmAccount, DemoPublicAccount } from '../../shared/evm-account.ts';
import {
  DemoWalletCapabilities, type ApprovalContext,
} from '../../shared/wallet-capabilities.ts';
import { ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';
import {
  demoConfig, DEMO_EVM_METHODS,
} from '../../shared/config.ts';
import {
  createManifestPreviewController,
} from '../../shared/manifest-preview.ts';
import { ercXOriginMismatch, type ErcXView } from '../../shared/ercx-view.ts';
import {
  ercXDemoOptions, ercXManifestInput, ercXViewFromUri, reconnectDemoSession,
  waitForInboundSelection,
} from '../../shared/ercx-demo.ts';
import { createDemoLogger } from '../../shared/log.ts';
import { createAttentionController } from '../../shared/attention.ts';
import { initPwa, initSpa } from '../../shared/shell.ts';
import { bindRelaySettingsForm, renderRelayAllowlist, renderRows } from '../../shared/settings-ui.ts';
import { DEMO_LOGO_URI, demoTheme, renderThemeButton } from '../../shared/ui-theme.ts';
import { relayPolicySummary } from '../../shared/relay-trust.ts';
import { createRelayPolicy, loadRelaySettings, type RelaySettings } from '../../shared/relay-settings.ts';
import { buildRuntimeConfig, runtimeSummaryRows } from '../../shared/runtime-config.ts';
import { buildModalConfig, transportKeyRows } from '../../shared/connection-details.ts';
import {
  formatBytes, formatLocalTime, localStorageStats, localTimeZone,
} from '../../shared/local-state.ts';
import { WalletSessionRegistry, walletSessionLabel } from '../../shared/wallet-sessions.ts';
import {
  loadPasskeys, loginPasskey, registerPasskey, savePasskey,
} from '../../shared/passkey-wallet.ts';
import {
  ConnectModal,
  group,
  ercxWallet,
  ercxWalletInvite,
  web,
} from '@dapp-connect/sdk';

const qrLogo = DEMO_LOGO_URI;
const capabilities = [...DEMO_EVM_METHODS];
const prefs = web('pairwise-example-wallet');
const attention = createAttentionController(prefs, { iconUrl: qrLogo });
let relaySettings: RelaySettings = loadRelaySettings(prefs, demoConfig.nostrRelays);
let relays = [...relaySettings.relays];
let relayPolicy = createRelayPolicy(relaySettings);
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const themeValue = document.querySelector<HTMLElement>('#theme-value')!;
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const disconnectButton = document.querySelector<HTMLButtonElement>('#disconnect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const status = document.querySelector<HTMLPreElement>('#status');
const config = document.querySelector<HTMLPreElement>('#config')!;
const referenceStats = document.querySelector<HTMLDivElement>('#reference-stats')!;
const settingsTime = document.querySelector<HTMLElement>('#settings-time');
const storageUsage = document.querySelector<HTMLElement>('#storage-usage');
const configSummary = document.querySelector<HTMLDivElement>('#config-summary')!;
const relayAllowlist = document.querySelector<HTMLDivElement>('#relay-allowlist')!;
const relayStatus = document.querySelector<HTMLPreElement>('#relay-status')!;
const relayInput = document.querySelector<HTMLTextAreaElement>('#relay-input')!;
const unknownRelayPolicy = document.querySelector<HTMLSelectElement>('#unknown-relay-policy')!;
const allowLocalhost = document.querySelector<HTMLInputElement>('#allow-localhost')!;
const relaySave = document.querySelector<HTMLButtonElement>('#relay-save')!;
const relayReset = document.querySelector<HTMLButtonElement>('#relay-reset')!;
const relaySettingsStatus = document.querySelector<HTMLDivElement>('#relay-settings-status')!;
const themeSettings = document.querySelector<HTMLButtonElement>('#theme-settings');
const notificationStatus = document.querySelector<HTMLElement>('#notification-status');
const notificationToggle = document.querySelector<HTMLButtonElement>('#notification-toggle');
const logs = document.querySelector<HTMLDivElement>('#logs')!;
const demoLogger = createDemoLogger({
  logs, status, requestState,
  clear: document.querySelector('#clear-logs'),
  count: document.querySelector('#log-count'),
  store: prefs,
});
const { append: appendLog, log } = demoLogger;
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
const sessionsEl = document.querySelector<HTMLDivElement>('#sessions')!;
const sessionCount = document.querySelector<HTMLSpanElement>('#session-count')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const permissionsEl = document.querySelector<HTMLDivElement>('#permissions')!;
const accountState = document.querySelector<HTMLSpanElement>('#account-state')!;
const requestCount = document.querySelector<HTMLSpanElement>('#request-count')!;
const requestsEl = document.querySelector<HTMLDivElement>('#requests')!;
const approval = document.querySelector<HTMLDivElement>('#approval')!;
const approvalTitle = document.querySelector<HTMLHeadingElement>('#approval-title')!;
const approvalDetail = document.querySelector<HTMLPreElement>('#approval-detail')!;
const approvalMeta = document.querySelector<HTMLDivElement>('#approval-meta')!;
const approveButton = document.querySelector<HTMLButtonElement>('#approve')!;
const rejectButton = document.querySelector<HTMLButtonElement>('#reject')!;
let account: DemoPublicAccount | undefined;
let passkeyLabel: string | undefined;
let passkeyBusy = false;
const sessions = new WalletSessionRegistry();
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
const ercXDirectionEl = document.querySelector<HTMLElement>('#ercx-direction')!;
const ercXAuthority = document.querySelector<HTMLElement>('#ercx-authority')!;
const ercXOrigin = document.querySelector<HTMLElement>('#ercx-origin')!;
const sessionEnvelope = document.querySelector<HTMLElement>('#session-envelope')!;
const localTransportKey = document.querySelector<HTMLElement>('#local-transport-key')!;
const peerTransportKey = document.querySelector<HTMLElement>('#peer-transport-key')!;
const sessionRelays = document.querySelector<HTMLElement>('#session-relays')!;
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
    ? 'Switch to signing-only mode'
    : 'Switch to read + sign mode';
  walletModeButton.dataset.mode = providerMode;
  const pill = document.querySelector<HTMLElement>('#provider-pill');
  if (pill) pill.textContent = providerMode === 'read+sign' ? 'read + sign' : 'signing only';
  const help = document.querySelector<HTMLElement>('#provider-help');
  if (help) {
    help.textContent = providerMode === 'read+sign'
      ? 'Read + sign exposes chain, account, call, and estimate methods plus signing.'
      : 'Signing-only exposes signing and transaction methods without read methods.';
  }
}

function refreshManifestPreview(): Promise<void> {
  const view = ercXView;
  return previewController.refresh(ercXManifestInput(demoConfig, view, location.href));
}

function renderErcXControls(): void {
  const view = ercXView;
  const state = ercXEndpoint?.session.state;
  const localKey = ercXEndpoint?.session.publicKey;
  const keys = transportKeyRows({
    localKey,
    inviteKey: view?.pubkey,
    peerKey: state?.remotePubkey,
  });
  ercXState.textContent = view ? 'Active' : 'Idle';
  ercXDirectionEl.textContent = view ? `${view.direction} · role ${view.role}` : '—';
  ercXAuthority.textContent = view?.authority ?? '—';
  ercXOrigin.textContent = view?.origin ?? '(none)';
  const activePq = state?.pqSuite ?? view?.pq?.[0];
  sessionEnvelope.textContent = `${view?.envelope ?? demoConfig.ercxEnvelope} · retention ${view?.retention ?? demoConfig.ercxRetention}s${activePq ? ` · PQ: ${activePq}` : ''}`;
  localTransportKey.textContent = keys.find((row) => row.label === 'Your ephemeral key')?.value
    ?? localKey ?? '—';
  peerTransportKey.textContent = keys.find((row) => row.label === 'Connected peer key')?.value
    ?? keys.find((row) => row.label === 'Invitation key')?.value
    ?? state?.remotePubkey ?? '—';
  sessionRelays.textContent = state?.relays?.join(', ') || '—';
  ercXMetadata.textContent = view?.manifest
    ? `Manifest hint: ${view.manifest} (unverified).`
    : 'No external metadata.';
  const mismatch = view ? ercXOriginMismatch(view) : undefined;
  ercXMismatch.hidden = !mismatch;
  ercXMismatch.textContent = mismatch ?? '';
  ercXReconnect.disabled = !view || !ercXEndpoint;
  const trust = view ? relayPolicySummary(relayPolicy, view.relays) : undefined;
  const trustWarning = trust && (trust.warnings.length || trust.rejected.length)
    ? ` Relay policy: ${[...trust.warnings, ...trust.rejected].join('; ')}.`
    : '';
  ercXNote.textContent = view
    ? `Authority, origin, and metadata are display context, not authorization.${trustWarning}`
    : 'No session.';
  renderProviderMode();
}

function requireAccount(): DemoPublicAccount {
  if (!account) throw new Error('Unlock a passkey first');
  return account;
}

async function signWithPasskey<T>(
  operation: (signer: DemoEvmAccount) => T | Promise<T>,
): Promise<T> {
  const current = requireAccount();
  const label = passkeyLabel;
  if (!label) throw new Error('Unlock a passkey first');
  const saved = loadPasskeys()[label];
  appendLog(`Requesting passkey assertion for ${label}…`);
  const login = await loginPasskey({
    label,
    ...(saved ? { credentialId: saved.credentialId } : {}),
  });
  if (login.address.toLowerCase() !== current.address.toLowerCase()) {
    login.account.dispose();
    throw new Error('Passkey account does not match the unlocked account');
  }
  const transient = new DemoEvmAccount(
    login.account.key,
    current.balance().wei,
    BigInt(current.nonce()),
  );
  login.account.dispose();
  try {
    const result = await operation(transient);
    account = new DemoPublicAccount(
      transient.address,
      transient.balance().wei,
      BigInt(transient.nonce()),
    );
    return result;
  } finally {
    transient.dispose();
  }
}

function createCapabilities(
  endpoint: ErcXDappConnectWallet,
  draftView: () => ErcXView | undefined,
): DemoWalletCapabilities {
  return new DemoWalletCapabilities({
    account: () => requireAccount(),
    signWithPasskey: (operation) => signWithPasskey(operation),
    chainId: demoConfig.chainId,
    approve: requestApproval,
    onAccountChange: renderAccount,
    approvalContext: () => {
      const entry = sessions.findByEndpoint(endpoint);
      const view = entry?.view ?? draftView();
      const state = endpoint.session.state;
      return {
        localPubkey: endpoint.session.publicKey,
        ...(state.remotePubkey === undefined ? {} : { peerPubkey: state.remotePubkey }),
        ...(view?.authority === undefined ? {} : { authority: view.authority }),
        ...(view?.origin === undefined ? {} : { origin: view.origin }),
        ...(state?.relays === undefined && view?.relays === undefined
          ? {}
          : { relays: state?.relays ?? view?.relays }),
        ...(entry === undefined
          ? { sessionLabel: walletSessionLabel(view, endpoint) }
          : { sessionId: entry.id, sessionLabel: entry.label }),
      };
    },
  });
}

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  renderThemeButton(themeButton, theme === 'dark');
  themeValue.textContent = `${theme === 'dark' ? 'Dark' : 'Light'} (stored locally)`;
  renderConfig();
}

function renderRelays(active = ercXEndpoint?.state.status === 'active'): void {
  const activeRelays = active ? (ercXEndpoint?.session.state.relays ?? [...relays]) : [];
  const trust = relayPolicySummary(relayPolicy, relays);
  const trustText = [
    ...trust.warnings,
    ...trust.rejected.map((relay) => `rejected ${relay}`),
  ].join('; ');
  const policyText = `unknown relays: ${relaySettings.unknown} · localhost: ${relaySettings.allowLocalhost ? 'allowed' : 'blocked'}`;
  relayStatus.textContent = `${relays.join(', ')}\n${active ? 'active' : 'idle'} · ${policyText}${trustText ? ` · ${trustText}` : ''}`;
  renderRelayAllowlist(relayAllowlist, relays, activeRelays, relayPolicy);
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
    ? `Unlocked: ${passkeyLabel} · passkey requested for each signature`
    : 'Passkey unlocked · passkey requested for each signature';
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

function renderApprovalMeta(context?: ApprovalContext): void {
  const entry = context?.sessionId === undefined
    ? sessions.active
    : sessions.get(context.sessionId);
  const endpoint = entry?.endpoint ?? ercXEndpoint;
  const view = entry?.view ?? ercXView;
  const state = endpoint?.session.state;
  const sessionLabel = context?.sessionLabel ?? entry?.label;
  const rows: Array<[string, string]> = [
    ...(sessionLabel === undefined ? [] : [['Session', sessionLabel] as [string, string]]),
    ['Method', context?.method ?? 'session request'],
    ['Account', account?.address ?? 'Locked'],
    ['Chain', demoConfig.chainId],
    ['Wallet ephemeral key', context?.localPubkey ?? endpoint?.session.publicKey ?? '—'],
    ['Peer ephemeral key', context?.peerPubkey ?? state?.remotePubkey ?? view?.pubkey ?? '—'],
    ['Authority', context?.authority ?? view?.authority ?? '—'],
    ['Origin', context?.origin ?? view?.origin ?? '(none)'],
    ['Relays', (context?.relays ?? state?.relays ?? view?.relays ?? []).join(', ') || '—'],
  ];
  approvalMeta.replaceChildren();
  for (const [label, value] of rows) {
    const cell = document.createElement('div');
    const key = document.createElement('span');
    key.textContent = label;
    const content = document.createElement('strong');
    content.textContent = value;
    cell.append(key, content);
    approvalMeta.append(cell);
  }
}

interface QueuedApproval {
  title: string;
  detail: string;
  context?: ApprovalContext | undefined;
  resolve: (approved: boolean) => void;
}

const approvalQueue: QueuedApproval[] = [];
let activeApproval: QueuedApproval | undefined;
let pendingInitialApproval: (() => void) | undefined;

function resolveInitialApprovalHandoff(): void {
  const resolve = pendingInitialApproval;
  pendingInitialApproval = undefined;
  resolve?.();
}

function waitForInitialApproval(timeoutMs = 2_500): Promise<void> {
  if (activeApproval || approvalQueue.length > 0) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pendingInitialApproval === finish) pendingInitialApproval = undefined;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    pendingInitialApproval = finish;
  });
}

function cancelAllApprovals(): void {
  resolveInitialApprovalHandoff();
  const queued = approvalQueue.splice(0);
  for (const item of queued) item.resolve(false);
  cancelApproval?.();
  attention.stopAlert();
}

function presentNextApproval(): void {
  if (activeApproval || approvalQueue.length === 0) return;
  const item = approvalQueue.shift()!;
  activeApproval = item;
  approvalTitle.textContent = item.title;
  approvalDetail.textContent = item.detail;
  renderApprovalMeta(item.context);
  approval.hidden = false;
  // Release any waiting ConnectModal handoff right after #approval is painted
  // so the two dialogs swap in the same frame with no blank-screen blink.
  resolveInitialApprovalHandoff();
  const pendingCount = 1 + approvalQueue.length;
  requestCount.textContent = `${pendingCount} pending`;
  requestState.textContent = 'Awaiting approval';
  renderRequest(
    item.title,
    approvalQueue.length
      ? `Waiting for your decision (+${approvalQueue.length} queued)`
      : 'Waiting for your decision',
  );
  const peerHint = item.context?.authority ?? item.context?.sessionLabel ?? 'Paired dapp';
  attention.startAlert('Approval required', {
    persistent: true,
    notify: {
      title: 'Wallet approval required',
      body: `${item.title} · ${peerHint}`,
      tag: 'wallet-approval',
    },
  });
  approveButton.focus();
  queueMicrotask(() => {
    if (!approval.hidden) approveButton.focus();
  });
  const finish = (approved: boolean): void => {
    cancelApproval = undefined;
    activeApproval = undefined;
    approval.hidden = true;
    approveButton.onclick = null;
    rejectButton.onclick = null;
    requestCount.textContent = `${approvalQueue.length} pending`;
    requestState.textContent = approved ? 'Approved' : 'Rejected';
    renderRequest(item.title, approved ? 'Approved locally' : 'Rejected locally');
    if (approvalQueue.length === 0) attention.stopAlert();
    item.resolve(approved);
    presentNextApproval();
  };
  approveButton.onclick = () => finish(true);
  rejectButton.onclick = () => finish(false);
  cancelApproval = () => finish(false);
}

function requestApproval(
  title: string,
  detail: string,
  context?: ApprovalContext,
): Promise<boolean> {
  return new Promise((resolve) => {
    approvalQueue.push({ title, detail, context, resolve });
    if (activeApproval) {
      const pendingCount = 1 + approvalQueue.length;
      requestCount.textContent = `${pendingCount} pending`;
      return;
    }
    presentNextApproval();
  });
}

function setSessionUi(source: string | undefined, _client?: string, permissions?: string[]): void {
  sessionState.textContent = source ? 'Active' : 'Idle';
  disconnectButton.hidden = !source;
  disconnectButton.disabled = !source;
  connectButton.hidden = false;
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
  const makeLine = (label: string, value: string): HTMLDivElement => {
    const line = document.createElement('div');
    line.className = 'session-line';
    const key = document.createElement('span');
    key.textContent = label;
    const content = document.createElement('span');
    content.textContent = value;
    line.append(key, content);
    return line;
  };
  const direction = ercXView
    ? `${ercXView.direction} · ${ercXView.authority}`
    : source;
  sessionEl.append(
    makeLine('Connection', direction),
    makeLine('Selected methods', permissions?.length ? permissions.join(', ') : '(none)'),
  );
}

function syncActiveSession(): void {
  const active = sessions.active;
  ercXEndpoint = active?.endpoint;
  ercXView = active?.view;
  ercXUri = active?.uri;
}

function renderSessions(): void {
  const entries = sessions.list();
  sessionCount.textContent = `${entries.length} ${entries.length === 1 ? 'session' : 'sessions'}`;
  sessionsEl.replaceChildren();
  if (!entries.length) {
    sessionsEl.className = 'session-list empty';
    const strong = document.createElement('strong');
    strong.textContent = 'No active sessions';
    const span = document.createElement('span');
    span.textContent = 'Connect a dapp to create a pairwise session.';
    sessionsEl.append(strong, span);
    return;
  }
  sessionsEl.className = 'session-list';
  for (const entry of entries) {
    const active = entry.id === sessions.activeId;
    const row = document.createElement('div');
    row.className = `session-row${active ? ' active' : ''}`;
    row.dataset.sessionId = entry.id;
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'session-select';
    select.dataset.sessionSelect = entry.id;
    select.setAttribute('aria-pressed', String(active));
    const title = document.createElement('strong');
    title.textContent = entry.label;
    const meta = document.createElement('span');
    const state = entry.endpoint.session.state;
    meta.textContent = [
      `${entry.direction} · ${entry.methods.length} method${entry.methods.length === 1 ? '' : 's'}`,
      `key ${entry.endpoint.session.publicKey.slice(0, 8)}… → ${state.remotePubkey?.slice(0, 8) ?? '—'}…`,
    ].join(' · ');
    select.append(title, meta);
    select.addEventListener('click', () => {
      sessions.select(entry.id);
      syncActiveSession();
      renderActiveSession();
      log(`Selected session: ${entry.label}`);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'session-close small';
    close.dataset.closeSession = entry.id;
    close.setAttribute('aria-label', `Disconnect ${entry.label}`);
    close.textContent = 'Disconnect';
    close.addEventListener('click', () => { void closeSession(entry.id); });
    row.append(select, close);
    sessionsEl.append(row);
  }
}

function renderActiveSession(): void {
  syncActiveSession();
  const active = sessions.active;
  renderSessions();
  if (!active) {
    setSessionUi(undefined);
    renderErcXControls();
    renderConfig();
    void refreshManifestPreview();
    return;
  }
  setSessionUi('ERC-X', active.endpoint.session.state.remotePubkey, active.methods);
  renderErcXControls();
  renderConfig();
  renderRelays(true);
  void refreshManifestPreview();
}

async function closeSession(id: string): Promise<void> {
  const active = sessions.get(id);
  if (!active) return;
  sessions.remove(id);
  syncActiveSession();
  renderActiveSession();
  log(`Disconnected session: ${active.label}`);
  await active.endpoint.close().catch((error) => appendLog(
    `Session close cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
  ));
}

function closeActiveSession(): void {
  const active = sessions.active;
  if (!active) return;
  void closeSession(active.id);
}

function closeAllSessions(): void {
  cancelAllApprovals();
  const entries = sessions.clear();
  syncActiveSession();
  for (const entry of entries) {
    void entry.endpoint.close().catch((error) => appendLog(
      `Session cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
    ));
  }
  renderActiveSession();
}

function renderReferenceStats(): void {
  const inv = localStorageStats();
  const last = demoLogger.lastActivityAt();
  const active = sessions.active;
  const state = active?.endpoint.session.state;
  const rows = [
    { label: 'Local time', value: formatLocalTime() },
    { label: 'Time zone', value: localTimeZone() },
    { label: 'Local storage', value: `${inv.keys} keys · ${formatBytes(inv.bytes)}` },
    { label: 'Last activity', value: last === undefined ? '—' : formatLocalTime(last) },
    { label: 'Relays', value: `${relays.length} configured · ${state?.relays.length ?? 0} active` },
    { label: 'Envelope', value: `${demoConfig.ercxEnvelope} · retention ${demoConfig.ercxRetention}s` },
    { label: 'Chain', value: `${demoConfig.chainId} · ${demoConfig.caipChainId}` },
    { label: 'Manifest CID', value: demoConfig.manifestCid },
    { label: 'Sessions', value: `${sessions.list().length} active${active ? ` · ${active.label}` : ''}` },
    { label: 'Passkey storage', value: 'credential ID + public address only' },
    { label: 'Key handling', value: 'passkey requested for every signature' },
  ];
  renderRows(referenceStats, rows);
  if (settingsTime) settingsTime.textContent = formatLocalTime();
  if (storageUsage) storageUsage.textContent = `${inv.keys} keys · ${formatBytes(inv.bytes)}`;
}

function renderConfig(): void {
  const state = ercXEndpoint?.session.state;
  const runtime = buildRuntimeConfig({
    side: 'wallet',
    config: demoConfig,
    relays,
    activeRelays: state?.status === 'active' ? state.relays : [],
    localKey: ercXEndpoint?.session.publicKey,
    peerKey: state?.remotePubkey,
    inviteKey: ercXView?.pubkey,
    view: ercXView,
    relayPolicy: { allowLocalhost: relaySettings.allowLocalhost, unknown: relaySettings.unknown },
    theme,
    providerMode,
    passkey: passkeyLabel ?? null,
    account: account
      ? {
          address: account.address,
          balance: account.balance().display,
          nonce: account.nonce(),
        }
      : null,
  });
  const sessionRows = sessions.list().map((entry) => ({
    id: entry.id,
    label: entry.label,
    direction: entry.direction,
    active: entry.id === sessions.activeId,
    methods: [...entry.methods],
    localKey: entry.endpoint.session.publicKey,
    peerKey: entry.endpoint.session.state.remotePubkey ?? null,
    relays: [...entry.endpoint.session.state.relays],
  }));
  const payload = {
    ...runtime,
    walletSessions: sessionRows,
    localTime: formatLocalTime(),
    timezone: localTimeZone(),
    localStorage: localStorageStats(),
  };
  config.textContent = JSON.stringify(payload, null, 2);
  const rows = runtimeSummaryRows(runtime);
  rows.push({ label: 'Active sessions', value: String(sessionRows.length) });
  rows.push({ label: 'Theme', value: runtime.theme as string });
  renderRows(configSummary, rows);
  renderRelays();
  renderReferenceStats();
}

const disconnectBanner = document.querySelector<HTMLDivElement>('#disconnect-banner');
const disconnectMessage = document.querySelector<HTMLSpanElement>('#disconnect-message');
const disconnectReconnectButton = document.querySelector<HTMLButtonElement>('#disconnect-reconnect');
const disconnectDismissButton = document.querySelector<HTMLButtonElement>('#disconnect-dismiss');

function showDisconnectBanner(message: string): void {
  if (!disconnectBanner || !disconnectMessage) return;
  disconnectMessage.textContent = message;
  disconnectBanner.hidden = false;
}

function hideDisconnectBanner(): void {
  if (disconnectBanner) disconnectBanner.hidden = true;
}

disconnectDismissButton?.addEventListener('click', () => hideDisconnectBanner());
disconnectReconnectButton?.addEventListener('click', () => {
  hideDisconnectBanner();
  if (account) connectButton.click();
});

let pqPreferred = true;

function connectModal(): ConnectModal {
  let ercEndpoint: ErcXDappConnectWallet | undefined;
  let draftView: ErcXView | undefined;
  let draftUri: string | undefined;
  const updateDraft = (uri: string, direction: 'initiator' | 'responder'): void => {
    try {
      draftUri = uri;
      draftView = ercXViewFromUri(uri, direction);
    } catch (error) {
      appendLog(`ERC-X disclosure unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnectWallet => {
    const endpoint = new ErcXDappConnectWallet(
      ercXDemoOptions(demoConfig, profile, location.origin, relays),
    );
    const sessionCapabilities = createCapabilities(endpoint, () => draftView);
    if (providerMode === 'read+sign') {
      sessionCapabilities.bindErcx(endpoint);
    } else {
      // Signing-only mode: expose no read provider so selection intersects down
      // to these methods and the dapp must use disclosure metadata for context.
      for (const method of SIGNING_ONLY_METHODS) {
        endpoint.handleEvm(method, (params, context) => sessionCapabilities.request({ method, params }, context));
      }
    }
    ercEndpoint = endpoint;
    return endpoint;
  };
  const inviteOption: {
    name: string;
    description: string;
    authority: string;
    chainId: number;
    origin: string;
    methods: string[];
    manifest?: string;
    pq?: ('ml-kem-768' | 'ml-kem-1024')[];
  } = {
    name: 'Create invitation',
    description: 'Create a whisper:// invitation for a dapp',
    authority: demoConfig.walletAuthority,
    chainId: demoConfig.chainNumber,
    origin: location.origin,
    methods: [...DEMO_EVM_METHODS],
    manifest: demoConfig.manifest ?? demoConfig.manifestCid,
    ...(pqPreferred ? { pq: ['ml-kem-768'] } : {}),
  };
  const groups = group('Dapp Connect (connect=v1)', [
    ercxWallet(() => createErcEndpoint('dapp'), {
      name: 'Accept invitation',
      description: 'Paste a dapp:// invitation from a dapp',
    }),
    ercxWalletInvite(() => createErcEndpoint('whisper'), inviteOption),
  ]);
  return new ConnectModal({
    theme: demoTheme(theme, 'wallet'),
    title: 'Connect dapp',
    subtitle: 'Pair with a dapp over Nostr relays.',
    pairingTtlMs: demoConfig.ercxConnectTimeoutMs,
    iconUrl: qrLogo,
    size: 'compact',
    badges: () => [
      `${demoConfig.ercxEnvelope.toUpperCase()} · ${demoConfig.ercxRetention}s`,
      `Chain ${demoConfig.chainNumber}`,
      pqPreferred ? 'Hybrid PQ · ML-KEM-768' : 'Classical',
    ],
    toggles: [
      {
        id: 'pq',
        label: 'Hybrid post-quantum (ML-KEM-768)',
        description: 'Encrypt session traffic with ML-KEM-768 + XChaCha20-Poly1305.',
        checked: pqPreferred,
        onChange: (checked) => {
          pqPreferred = checked;
          if (checked) inviteOption.pq = ['ml-kem-768'];
          else delete inviteOption.pq;
        },
      },
    ],
    labels: {
      preparing: 'Preparing invitation…',
      connecting: 'Connecting dapp…',
      approving: 'Pairing confirmed — waiting for dapp request…',
      waiting: 'Waiting for dapp to connect…',
      connect: 'Connect dapp',
      copy: 'Copy invitation link',
      qrHint: 'Scan or copy this whisper:// invitation in the dapp.',
      pasteHint: 'Paste the dapp:// invitation from the dapp.',
      pastePlaceholder: 'Paste dapp:// invitation link',
      pasteStatus: 'Ready to connect the dapp.',
      config: 'Connection details',
    },
    footer: { text: 'Pairing never approves signing or transactions.' },
    groups,
    config: () => buildModalConfig({
      side: 'wallet',
      config: demoConfig,
      view: draftView,
      localKey: ercEndpoint?.session.publicKey,
      peerKey: ercEndpoint?.session.state.remotePubkey,
      inviteKey: draftView?.pubkey,
      relays,
      methods: capabilities,
      account: account?.address,
      relayPolicy: { allowLocalhost: relaySettings.allowLocalhost, unknown: relaySettings.unknown },
    }),
    qr: { logo: qrLogo, logoSize: 0.2, logoPadding: 0.12, margin: 4 },
    onAction: (action, wallet) => {
      if (wallet.kind === 'ercx' && action.uri) {
        updateDraft(action.uri, ercXDirection(wallet.id));
      }
    },
    onConnect: (input, wallet) => {
      if (wallet.kind === 'ercx' && input) {
        updateDraft(input, ercXDirection(wallet.id));
      }
    },
    onConnected: async (_result, wallet) => {
      if (wallet.kind !== 'ercx') return;
      const endpoint = ercEndpoint;
      if (!endpoint) throw new Error('ERC-X endpoint is unavailable');
      hideDisconnectBanner();
      const direction = ercXDirection(wallet.id);
      const selected = await waitForInboundSelection(endpoint);
      const state = endpoint.session.state;
      if (draftUri === undefined) throw new Error('ERC-X invitation is unavailable');
      const entry = sessions.add({
        endpoint,
        view: draftView,
        uri: draftUri,
        direction,
        methods: selected,
      });
      endpoint.onClose(() => {
        resolveInitialApprovalHandoff();
        if (!sessions.get(entry.id)) return;
        sessions.remove(entry.id);
        syncActiveSession();
        renderActiveSession();
        showDisconnectBanner(`Session ended by peer (${entry.label}).`);
        attention.pulseAlert('Session ended', {
          title: 'Dapp disconnected',
          body: `Session ended by peer (${entry.label}).`,
          tag: 'wallet-disconnect',
        });
        log(`Session disconnected by peer: ${entry.label}`);
      });
      syncActiveSession();
      renderActiveSession();
      log(
        `Paired over ERC-X (${direction}).\n` +
        `Session: ${entry.label}\n` +
        `Authority: ${draftView?.authority ?? '(unknown)'}\n` +
        `Origin: ${draftView?.origin ?? '(none)'}\n` +
        `Relays: ${state.relays.join(', ')}\n` +
        `Methods: ${selected.join(', ') || '(awaiting peer selection)'} (transport selection only)`,
      );
      if (selected.includes('evm_manifest')) {
        await waitForInitialApproval(2_500);
      }
    },
    onError: (error) => { log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`); },
  });
}


function lockWallet(): void {
  closeAllSessions();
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
  closeAllSessions();
  const publicAccount = new DemoPublicAccount(
    next.address,
    next.balance().wei,
    BigInt(next.nonce()),
  );
  next.dispose();
  account = publicAccount;
  passkeyLabel = label;
  passkeyInput.value = label;
  renderPasskeyList();
  renderAccount();
  log(`${message}\nAccount: ${publicAccount.address}\nKey material discarded; each signature requests the passkey again.`);
}

connectButton.addEventListener('click', () => {
  if (!account) {
    log('Unlock a passkey first.');
    return;
  }
  let verdict;
  try {
    verdict = relayPolicy.assert(relays);
  } catch (error) {
    log(`Connection blocked: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  for (const warning of verdict.warnings) appendLog(warning);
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
  closeActiveSession();
});

ercXReconnect.addEventListener('click', async () => {
  const active = sessions.active;
  if (!active?.view || !active.uri) return;
  const direction = active.view.direction;
  ercXReconnect.disabled = true;
  try {
    const state = await reconnectDemoSession(active.endpoint);
    active.view = ercXViewFromUri(
      active.uri,
      direction,
      active.endpoint.session.selectedInbound,
      state.relays,
    );
    active.methods = [...active.endpoint.session.selectedInbound].sort();
    syncActiveSession();
    renderActiveSession();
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
  closeAllSessions();
  renderAccount();
  log('Wallet locked. Create or unlock a passkey.');
}

window.setInterval(() => {
  const removed = sessions.pruneClosed();
  if (!removed.length) return;
  syncActiveSession();
  renderActiveSession();
  for (const entry of removed) log(`Session closed by peer: ${entry.label}`);
}, 1_000);


function bindSettings(): void {
  bindRelaySettingsForm({
    elements: {
      input: relayInput,
      unknown: unknownRelayPolicy,
      allowLocalhost,
      save: relaySave,
      reset: relayReset,
      status: relaySettingsStatus,
    },
    store: prefs,
    defaults: demoConfig.nostrRelays,
    initial: relaySettings,
    onChange: (next) => {
      relaySettings = next;
      relays = [...next.relays];
      relayPolicy = createRelayPolicy(next);
      renderRelays();
      renderConfig();
      appendLog(`Relay settings updated: ${relays.join(', ')} · unknown=${next.unknown} · localhost=${next.allowLocalhost ? 'allowed' : 'blocked'}`);
    },
  });
  themeSettings?.addEventListener('click', () => themeButton.click());
  attention.bindControls(notificationStatus, notificationToggle);
}


bindSettings();
window.setInterval(renderReferenceStats, 1_000);
applyTheme();
initWallet();
initSpa();
initPwa('dapp-connect-wallet');
