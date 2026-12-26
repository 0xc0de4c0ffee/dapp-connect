import {
  ErcXDappConnect, EvmConnector, assertEvmAccounts, assertEvmChainId,
  type EvmRequestArguments,
} from '@dapp-connect/sdk/evm';
import {
  demoConfig, DEMO_EVM_METHODS,
} from '../../shared/config.ts';
import {
  createManifestPreviewController,
} from '../../shared/manifest-preview.ts';
import { ercXOriginMismatch, type ErcXView } from '../../shared/ercx-view.ts';
import {
  ercXDemoOptions, ercXManifestInput, ercXViewFromUri, reconnectDemoSession,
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
import { requestVaultContext } from '../../shared/vault-context.ts';
import {
  formatBytes, formatLocalTime, localStorageStats, localTimeZone,
} from '../../shared/local-state.ts';
import {
  ConnectModal,
  Rpc,
  persist,
  group,
  ercx,
  ercxAccept,
  web,
} from '@dapp-connect/sdk';

const evmAddress = demoConfig.contract;
const qrLogo = DEMO_LOGO_URI;

const permissions = [...DEMO_EVM_METHODS];

const prefs = web('pairwise-example-dapp');
const attention = createAttentionController(prefs, { iconUrl: qrLogo });
let relaySettings: RelaySettings = loadRelaySettings(prefs, demoConfig.nostrRelays);
let relays = [...relaySettings.relays];
let relayPolicy = createRelayPolicy(relaySettings);
const status = document.querySelector<HTMLPreElement>('#status');
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const themeValue = document.querySelector<HTMLElement>('#theme-value')!;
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
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const heroChain = document.querySelector<HTMLElement>('#hero-chain')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const demoLogger = createDemoLogger({
  logs, status, requestState,
  clear: document.querySelector('#clear-logs'),
  count: document.querySelector('#log-count'),
  store: prefs,
});
const { append: appendLog, log } = demoLogger;
const network = document.querySelector<HTMLSpanElement>('#network')!;
const account = document.querySelector<HTMLElement>('#account')!;
const balanceEl = document.querySelector<HTMLElement>('#balance')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const sessionSource = document.querySelector<HTMLElement>('#session-source')!;
const contractLabel = document.querySelector<HTMLElement>('#contract-label')!;
const networkLabel = document.querySelector<HTMLElement>('#network-label')!;
const permissionChips = document.querySelector<HTMLDivElement>('#permissions')!;
const personalSignButton = document.querySelector<HTMLButtonElement>('#personal-sign')!;
const typedDataButton = document.querySelector<HTMLButtonElement>('#typed-data')!;
const sendTxButton = document.querySelector<HTMLButtonElement>('#send-tx')!;
const disconnectButton = document.querySelector<HTMLButtonElement>('#disconnect')!;
let requester: { request(request: EvmRequestArguments): Promise<unknown> } | undefined;
let sessionAccount: string | undefined;
let sessionChain: string | undefined;
let rpc: Rpc | undefined;
let disconnectActive: (() => Promise<void>) | undefined;
let ercXEndpoint: ErcXDappConnect | undefined;
interface SavedDapp { connectedAt: number }
const sessions = persist<SavedDapp>(prefs, 'dapp-session', 1);
let theme = prefs.get<'light' | 'dark'>('theme', 'light');
let ercXView: ErcXView | undefined;
let ercXUri: string | undefined;
let sessionMethods: string[] = [];
let connectionApprovalPending = false;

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

function ercXDirection(walletId: string): 'initiator' | 'responder' {
  return walletId === 'ercx-accept' ? 'responder' : 'initiator';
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
  ercXState.textContent = connectionApprovalPending ? 'Approval' : view ? 'Active' : 'Idle';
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

function ethAmount(value: unknown): string {
  try {
    const wei = BigInt(String(value));
    const whole = wei / 10n ** 18n;
    const fraction = (wei % 10n ** 18n).toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    return String(value);
  }
}

function setSessionUi(
  source: string | undefined,
  chain?: string,
  address?: string,
  balance?: string,
  methods: string[] = [],
): void {
  network.textContent = chain ? `Chain ${chain}` : 'Not connected';
  heroChain.textContent = chain ? `Chain ${chain}` : 'Not connected';
  networkLabel.textContent = chain
    ? chain === '0x1' ? 'Ethereum mainnet' : `Chain ${chain}`
    : 'Not connected';
  sessionState.textContent = source ? 'Active' : 'Idle';
  sessionSource.textContent = source ?? '—';
  account.textContent = address
    ? `${address.slice(0, 10)}…${address.slice(-6)}`
    : source ? 'Not disclosed (signing only)' : 'Not connected';
  balanceEl.textContent = balance !== undefined ? `${ethAmount(balance)} ETH` : '—';
  connectButton.hidden = Boolean(source);
  disconnectButton.hidden = !source;
  disconnectButton.disabled = !source;
  walletChip.hidden = !address;
  walletChip.textContent = address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '—';
  permissionChips.replaceChildren();
  if (!source) return;
  for (const method of methods) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = method;
    permissionChips.append(chip);
  }
}

function renderReferenceStats(): void {
  const inv = localStorageStats();
  const state = ercXEndpoint?.session.state;
  const active = ercXEndpoint?.state.status === 'active';
  const activeRelays = active ? state?.relays ?? [] : [];
  const last = demoLogger.lastActivityAt();
  const rows = [
    { label: 'Local time', value: formatLocalTime() },
    { label: 'Time zone', value: localTimeZone() },
    { label: 'Local storage', value: `${inv.keys} keys · ${formatBytes(inv.bytes)}` },
    { label: 'Last activity', value: last === undefined ? '—' : formatLocalTime(last) },
    { label: 'Relays', value: `${relays.length} configured · ${activeRelays.length} active` },
    { label: 'Envelope', value: `${demoConfig.ercxEnvelope} · retention ${demoConfig.ercxRetention}s` },
    { label: 'Chain', value: `${demoConfig.chainId} · ${demoConfig.caipChainId}` },
    { label: 'Manifest CID', value: demoConfig.manifestCid },
    { label: 'Session', value: active ? `active · ${ercXView?.direction ?? '—'}` : 'idle' },
  ];
  renderRows(referenceStats, rows);
  if (settingsTime) settingsTime.textContent = formatLocalTime();
  if (storageUsage) storageUsage.textContent = `${inv.keys} keys · ${formatBytes(inv.bytes)}`;
}

function renderConfig(): void {
  const state = ercXEndpoint?.session.state;
  const runtime = buildRuntimeConfig({
    side: 'dapp',
    config: demoConfig,
    relays,
    activeRelays: state?.status === 'active' ? state.relays : [],
    localKey: ercXEndpoint?.session.publicKey,
    peerKey: state?.remotePubkey,
    inviteKey: ercXView?.pubkey,
    view: ercXView,
    relayPolicy: { allowLocalhost: relaySettings.allowLocalhost, unknown: relaySettings.unknown },
    theme,
  });
  const inv = localStorageStats();
  const payload = {
    ...runtime,
    localTime: formatLocalTime(),
    timezone: localTimeZone(),
    localStorage: inv,
  };
  config.textContent = JSON.stringify(payload, null, 2);
  const rows = runtimeSummaryRows(runtime);
  rows.push({
    label: 'Session methods',
    value: ercXView?.methods.join(', ') || ercXEndpoint?.session.selectedOutbound.join(', ') || '—',
  });
  rows.push({ label: 'Theme', value: runtime.theme as string });
  renderRows(configSummary, rows);
  renderRelays();
  renderReferenceStats();
}

function reset(clearPersisted = true): void {
  const disconnect = disconnectActive;
  disconnectActive = undefined;
  void disconnect?.().catch((error) => appendLog(
    `Disconnect cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
  ));
  if (clearPersisted) sessions.clear();
  personalSignButton.disabled = true;
  typedDataButton.disabled = true;
  sendTxButton.disabled = true;
  disconnectButton.disabled = true;
  sessionAccount = undefined;
  sessionChain = undefined;
  sessionMethods = [];
  rpc = undefined;
  requester = undefined;
  ercXView = undefined;
  ercXUri = undefined;
  ercXEndpoint = undefined;
  connectionApprovalPending = false;
  attention.stopAlert();
  setSessionUi(undefined);
  renderConfig();
  renderErcXControls();
  void refreshManifestPreview();
  if (clearPersisted) appendLog('Wallet disconnect / new session ready.');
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
  connectButton.click();
});

let pqPreferred = true;

function connectModal(): ConnectModal {
  let ercEndpoint: ErcXDappConnect | undefined;
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnect => {
    const endpoint = new ErcXDappConnect(
      ercXDemoOptions(demoConfig, profile, location.origin, relays),
    );
    ercEndpoint = endpoint;
    ercXEndpoint = endpoint;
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
    description: 'Create a dapp:// invitation for a wallet',
    authority: demoConfig.authority,
    chainId: demoConfig.chainNumber,
    origin: location.origin,
    methods: permissions,
    manifest: demoConfig.manifest ?? demoConfig.manifestCid,
    ...(pqPreferred ? { pq: ['ml-kem-768'] } : {}),
  };
  const groups = group('Dapp Connect (connect=v1)', [
    ercx(() => createErcEndpoint('dapp'), inviteOption),
    ercxAccept(() => createErcEndpoint('whisper'), {
      name: 'Accept invitation',
      description: 'Paste a whisper:// invitation from a wallet',
    }),
  ]);
  return new ConnectModal({
    theme: demoTheme(theme, 'dapp'),
    groups,
    size: 'compact',
    pairingTtlMs: demoConfig.ercxConnectTimeoutMs,
    title: 'Connect wallet',
    subtitle: 'Pair with a wallet over Nostr relays.',
    iconUrl: qrLogo,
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
      connecting: 'Connecting wallet…',
      approving: 'Waiting for wallet approval…',
      waiting: 'Waiting for wallet to connect…',
      connect: 'Connect wallet',
      copy: 'Copy invitation link',
      qrHint: 'Scan or copy this dapp:// invitation in the wallet.',
      pasteHint: 'Paste the whisper:// invitation from the wallet.',
      pastePlaceholder: 'Paste whisper:// invitation link',
      pasteStatus: 'Ready to connect the wallet.',
      config: 'Connection details',
    },
    footer: { text: 'Pairing never approves signing or transactions.' },
    config: () => buildModalConfig({
      side: 'dapp',
      config: demoConfig,
      view: ercXView,
      localKey: ercEndpoint?.session.publicKey,
      peerKey: ercEndpoint?.session.state.remotePubkey,
      inviteKey: ercXView?.pubkey,
      relays,
      methods: permissions,
      relayPolicy: { allowLocalhost: relaySettings.allowLocalhost, unknown: relaySettings.unknown },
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
      if (wallet.kind === 'ercx') {
        const endpoint = ercEndpoint;
        if (!endpoint) throw new Error('ERC-X endpoint is unavailable');
        hideDisconnectBanner();
        const selected = await endpoint.select(permissions);
        if (ercXUri) {
          setErcXView(
            ercXUri,
            ercXDirection(wallet.id),
            selected,
            endpoint.session.state.relays,
          );
        }
        const activeRequester = { request: (request: EvmRequestArguments) => endpoint.request(request) };
        const setupRequester = {
          request: (request: EvmRequestArguments) => endpoint.request(request, {
            timeoutMs: Math.min(demoConfig.ercxRequestTimeoutMs, 10_000),
          }),
        };
        // A wallet-created invite can name the account even when the wallet exposes
        // only signing methods and cannot answer eth_accounts/eth_chainId.
        const inviteAccount = ercXDirection(wallet.id) === 'responder' &&
          /^0x[0-9a-fA-F]{40}$/.test(ercXView?.authority ?? '')
          ? ercXView?.authority
          : undefined;
        await finishConnecting(
          activeRequester,
          'ERC-X',
          inviteAccount,
          `0x${BigInt(ercXView?.chainId ?? demoConfig.chainNumber).toString(16)}`,
          selected,
          setupRequester,
        );
        requester = activeRequester;
        disconnectActive = () => endpoint.close();
        endpoint.onClose(() => {
          if (ercXEndpoint !== endpoint) return;
          reset(false);
          showDisconnectBanner('Session ended by wallet.');
          attention.pulseAlert('Wallet disconnected', {
            title: 'Wallet disconnected',
            body: 'Session ended by wallet.',
            tag: 'dapp-disconnect',
          });
          log('Session disconnected by wallet.');
        });
        renderErcXControls();
        renderRelays(true);
        return;
      }
    },
    onError: (error, wallet) => {
      log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`);
      if (wallet?.kind === 'ercx') reset(false);
    },
  });
}

async function finishConnecting(
  activeRequester: { request(request: EvmRequestArguments): Promise<unknown> },
  source: string,
  knownAccount?: string,
  knownChain?: string,
  selectedMethods: string[] = [],
  setupRequester: { request(request: EvmRequestArguments): Promise<unknown> } = activeRequester,
): Promise<void> {
  personalSignButton.disabled = true;
  typedDataButton.disabled = true;
  sendTxButton.disabled = true;
  disconnectButton.disabled = true;
  const chainReader = new Rpc(setupRequester);
  let readChainId: string | undefined;
  try {
    readChainId = assertEvmChainId(await chainReader.chainIdValue());
  } catch (error) {
    appendLog(`Read provider chain lookup unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  let accounts: string[] = [];
  try {
    accounts = assertEvmAccounts(await chainReader.accounts());
  } catch (error) {
    appendLog(`Read provider account lookup unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const chainId = readChainId ?? (knownChain === undefined ? undefined : assertEvmChainId(knownChain));
  if (!chainId) throw new Error('Wallet returned no chain');
  const selected = accounts[0] ?? knownAccount;
  let balance: string | undefined;
  if (selected && selectedMethods.includes('evm_manifest') && selectedMethods.includes('eth_call')) {
    connectionApprovalPending = true;
    sessionState.textContent = 'Approving';
    requestState.textContent = 'Awaiting approval';
    attention.startAlert('Waiting for wallet', { persistent: true });
    renderErcXControls();
    appendLog('Waiting for wallet approval of the example vault manifest…');
    try {
      const vault = await requestVaultContext(activeRequester, demoConfig, selected);
      balance = vault.balance;
    } catch (error) {
      connectionApprovalPending = false;
      sessionState.textContent = 'Idle';
      attention.stopAlert();
      renderErcXControls();
      throw error;
    }
    connectionApprovalPending = false;
    attention.stopAlert();
    attention.pulseAlert('Wallet connected', {
      title: 'Wallet connected',
      body: 'Manifest approved. Session is active.',
      tag: 'dapp-connected',
    });
  }
  const nextRpc = new Rpc(activeRequester, chainId);
  sessions.save({ connectedAt: Date.now() });
  sessionAccount = selected;
  sessionChain = chainId;
  sessionMethods = [...selectedMethods];
  rpc = nextRpc;
  setSessionUi(source, chainId, selected, balance, sessionMethods);
  log(
    `Connected.\nChain: ${chainId}\nAccount: ${selected ?? 'not disclosed (signing-only)'}` +
    (balance === undefined ? '' : `\nVault balance: ${ethAmount(balance)} ETH`),
  );
  personalSignButton.disabled = false;
  typedDataButton.disabled = !selected;
  sendTxButton.disabled = !selected;
  disconnectButton.disabled = false;
}

connectButton.addEventListener('click', () => {
  let verdict;
  try {
    verdict = relayPolicy.assert(relays);
  } catch (error) {
    log(`Connection blocked: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  reset();
  log('Choose dapp:// or whisper:// pairing…');
  for (const warning of verdict.warnings) appendLog(warning);
  connectModal().open();
});

personalSignButton.addEventListener('click', async () => {
  if (!requester) return;
  attention.startAlert('Waiting for wallet', { persistent: true });
  try {
    const message = `Example application login ${new Date().toISOString()}`;
    const signature = await requester.request({
      method: 'personal_sign',
      params: sessionAccount ? [message, sessionAccount] : [message],
    });
    attention.stopAlert();
    attention.pulseAlert('Message signed', {
      title: 'Signature received',
      body: 'personal_sign approved by wallet.',
      tag: 'dapp-response',
    });
    log(`personal_sign\n\n${String(signature)}`);
  } catch (error) {
    attention.stopAlert();
    attention.pulseAlert('Request declined', {
      title: 'Signature failed',
      body: error instanceof Error ? error.message : String(error),
      tag: 'dapp-response',
    });
    log(`personal_sign failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

typedDataButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount || !sessionChain) return;
  attention.startAlert('Waiting for wallet', { persistent: true });
  try {
    const abi = new EvmConnector(requester, sessionChain);
    const payload = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        VaultMessage: [
          { name: 'title', type: 'string' },
          { name: 'body', type: 'string' },
          { name: 'nonce', type: 'uint256' },
        ],
      },
      primaryType: 'VaultMessage',
      domain: {
        name: 'Example application',
        version: '1',
        chainId: Number(BigInt(sessionChain)),
        verifyingContract: evmAddress,
      },
      message: {
        title: 'Example message',
        body: 'Typed data approved locally in the wallet.',
        nonce: Date.now(),
      },
    };
    const signature = await abi.signTypedData(sessionAccount, payload);
    attention.stopAlert();
    attention.pulseAlert('Typed data signed', {
      title: 'Signature received',
      body: 'eth_signTypedData_v4 approved by wallet.',
      tag: 'dapp-response',
    });
    log(`eth_signTypedData_v4\n\n${String(signature)}`);
  } catch (error) {
    attention.stopAlert();
    attention.pulseAlert('Request declined', {
      title: 'Typed data failed',
      body: error instanceof Error ? error.message : String(error),
      tag: 'dapp-response',
    });
    log(`Typed data failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

sendTxButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount || !sessionChain || !rpc) return;
  attention.startAlert('Waiting for wallet', { persistent: true });
  try {
    const call = {
      contract: evmAddress,
      function: 'transfer(address,uint256)',
      args: [evmAddress, '0'],
      from: sessionAccount,
      value: '0x2386f26fc10000',
    };
    let estimate: unknown = 'unavailable';
    try {
      estimate = await rpc.estimateGas(call);
    } catch (error) {
      appendLog(`Gas estimate unavailable from read provider: ${error instanceof Error ? error.message : String(error)}`);
    }
    const hash = await rpc.sendTransaction(call);
    let balance: unknown = undefined;
    try {
      balance = await rpc.call({
        contract: evmAddress,
        function: 'balanceOf(address)',
        args: [sessionAccount],
      }, 'uint256');
    } catch {
      // A wallet may be signing-only; the transaction still succeeded.
    }
    attention.stopAlert();
    attention.pulseAlert('Transaction sent', {
      title: 'Transaction approved',
      body: `Hash: ${String(hash).slice(0, 14)}…`,
      tag: 'dapp-response',
    });
    setSessionUi('ERC-X', sessionChain, sessionAccount,
      balance === undefined ? undefined : String(balance), sessionMethods);
    log(`eth_estimateGas: ${estimate}\neth_sendTransaction: ${hash}\nBalance: ${balance === undefined ? 'unavailable' : `${ethAmount(balance)} ETH`}`);
  } catch (error) {
    attention.stopAlert();
    attention.pulseAlert('Transaction declined', {
      title: 'Transaction failed',
      body: error instanceof Error ? error.message : String(error),
      tag: 'dapp-response',
    });
    log(`Transaction failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

disconnectButton.addEventListener('click', () => {
  reset();
  log('Disconnected. The dapp no longer has an active wallet session.');
});

ercXReconnect.addEventListener('click', async () => {
  if (!ercXEndpoint || !ercXView) return;
  ercXReconnect.disabled = true;
  try {
    const state = await reconnectDemoSession(ercXEndpoint);
    if (ercXUri) {
      setErcXView(
        ercXUri,
        ercXView.direction,
        ercXEndpoint.session.selectedOutbound,
        state.relays,
      );
    }
    log(`ERC-X reconnect succeeded.\nRelays: ${state.relays.join(', ')}`);
  } catch (error) {
    log(`ERC-X reconnect failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    renderErcXControls();
  }
});

themeButton.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  prefs.set('theme', theme);
  applyTheme();
  appendLog(`Theme: ${theme}`);
});

function restoreDappNotice(): void {
  const saved = sessions.load();
  if (!saved) return;
  sessions.clear();
  if (status) status.textContent = 'Previous session closed. Reconnect your wallet to continue.';
  requestState.textContent = 'Reconnect';
  appendLog('Previous dapp session requires an explicit wallet reconnect.');
}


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
contractLabel.textContent = `${evmAddress.slice(0, 6)}…${evmAddress.slice(-4)}`;
applyTheme();
reset(false);
restoreDappNotice();
initSpa();
initPwa('dapp-connect-dapp');
