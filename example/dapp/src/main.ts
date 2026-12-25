import '../../shared/example.css';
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
import {
  ercXConfigItems, ercXOriginMismatch, type ErcXView,
} from '../../shared/ercx-view.ts';
import {
  ercXDemoOptions, ercXManifestInput, ercXViewFromUri, reconnectDemoSession,
} from '../../shared/ercx-demo.ts';
import { createDemoLogger } from '../../shared/log.ts';
import { initPwa, initSpa } from '../../shared/shell.ts';
import { renderRelayAllowlist, renderRows } from '../../shared/settings-ui.ts';
import { DEMO_LOGO_URI, demoTheme, renderThemeButton } from '../../shared/ui-theme.ts';
import {
  ConnectModal,
  Rpc,
  persist,
  RelayPolicy,
  group,
  ercx,
  ercxAccept,
  web,
} from '@dapp-connect/sdk';

const relays = [...demoConfig.nostrRelays];
const relayPolicy = new RelayPolicy({ allowLocalhost: true, unknown: 'warn' });
const evmAddress = demoConfig.contract;
const qrLogo = DEMO_LOGO_URI;

const permissions = [...DEMO_EVM_METHODS];

const prefs = web('pairwise-example-dapp');
const status = document.querySelector<HTMLPreElement>('#status');
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const themeValue = document.querySelector<HTMLElement>('#theme-value')!;
const config = document.querySelector<HTMLPreElement>('#config')!;
const configSummary = document.querySelector<HTMLDivElement>('#config-summary')!;
const relayAllowlist = document.querySelector<HTMLDivElement>('#relay-allowlist')!;
const relayStatus = document.querySelector<HTMLPreElement>('#relay-status')!;
const logs = document.querySelector<HTMLDivElement>('#logs')!;
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const heroChain = document.querySelector<HTMLElement>('#hero-chain')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const { append: appendLog, log } = createDemoLogger({
  logs, status, requestState,
  clear: document.querySelector('#clear-logs'),
  count: document.querySelector('#log-count'),
});
const network = document.querySelector<HTMLSpanElement>('#network')!;
const account = document.querySelector<HTMLElement>('#account')!;
const balanceEl = document.querySelector<HTMLElement>('#balance')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const sessionSource = document.querySelector<HTMLElement>('#session-source')!;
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

const ercXState = document.querySelector<HTMLSpanElement>('#ercx-state')!;
const ercXAuthority = document.querySelector<HTMLElement>('#ercx-authority')!;
const ercXOrigin = document.querySelector<HTMLElement>('#ercx-origin')!;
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
  relayStatus.textContent = `${relays.join(', ')} · ${active ? 'active' : 'idle'}`;
  renderRelayAllowlist(relayAllowlist, relays, activeRelays);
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
  const networkLabel = document.querySelector<HTMLElement>('#network-label');
  if (networkLabel) networkLabel.textContent = chain ? `Chain ${chain}` : 'Not connected';
  sessionState.textContent = source ? 'Active' : 'Idle';
  sessionSource.textContent = source ?? '—';
  account.textContent = address ? `${address.slice(0, 10)}…${address.slice(-6)}` : 'Not connected';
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

function renderConfig(): void {
  const runtime = {
    nostrRelayUrl: demoConfig.nostrRelayUrl,
    nostrRelays: [...relays],
    chainId: demoConfig.chainId,
    caipChainId: demoConfig.caipChainId,
    contract: demoConfig.contract,
    authority: demoConfig.authority,
    walletAuthority: demoConfig.walletAuthority,
    ...(demoConfig.manifest === undefined ? {} : { manifest: demoConfig.manifest }),
    ...(demoConfig.manifestGateway === undefined ? {} : { manifestGateway: demoConfig.manifestGateway }),
    transportPubkey: ercXEndpoint?.session.publicKey ?? '(generated on pairing)',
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
    ercx: ercXView ?? 'not used',
    theme,
  };
  config.textContent = JSON.stringify(runtime, null, 2);
  renderRows(configSummary, [
    { label: 'Relays', value: runtime.nostrRelays.join(', ') },
    { label: 'Envelope', value: `${runtime.ercX.envelope} · retention ${runtime.ercX.retention}s` },
    { label: 'Timeouts', value: `${demoConfig.ercxConnectTimeoutMs}ms connect · ${demoConfig.ercxRequestTimeoutMs}ms request` },
    { label: 'Chain', value: runtime.chainId },
    { label: 'Contract', value: runtime.contract },
    { label: 'Transport key', value: runtime.transportPubkey },
    { label: 'Active relays', value: runtime.activeRelays.join(', ') },
    { label: 'Peer', value: ercXView ? `${ercXView.direction} · ${ercXView.authority}` : 'none' },
    { label: 'Theme', value: runtime.theme },
  ]);
  renderRelays();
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
  setSessionUi(undefined);
  renderConfig();
  renderErcXControls();
  void refreshManifestPreview();
  if (clearPersisted) appendLog('Wallet disconnect / new session ready.');
}

function connectModal(): ConnectModal {
  let ercEndpoint: ErcXDappConnect | undefined;
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnect => {
    const endpoint = new ErcXDappConnect(
      ercXDemoOptions(demoConfig, profile, location.origin),
    );
    ercEndpoint = endpoint;
    ercXEndpoint = endpoint;
    return endpoint;
  };
  const groups = group('ERC-X connect=v1', [
    ercx(() => createErcEndpoint('dapp'), {
      name: 'Create invitation',
      description: 'Create a dapp:// connect=v1 invitation for a wallet',
      authority: demoConfig.authority, chainId: demoConfig.chainNumber,
      origin: location.origin, methods: permissions,
      ...(demoConfig.manifest === undefined ? {} : { manifest: demoConfig.manifest }),
    }),
    ercxAccept(() => createErcEndpoint('whisper'), {
      name: 'Accept invitation',
      description: 'Accept a whisper:// connect=v1 invitation from a wallet',
    }),
  ]);
  return new ConnectModal({
    theme: demoTheme(theme),
    groups,
    size: 'wide',
    pairingTtlMs: demoConfig.ercxConnectTimeoutMs,
    title: 'Connect wallet',
    subtitle: 'Choose how to connect the wallet over Nostr.',
    iconUrl: qrLogo,
    labels: {
      preparing: 'Preparing invitation…',
      connecting: 'Connecting wallet…',
      waiting: 'Waiting for the wallet to connect…',
      qrHint: 'Scan or copy this dapp:// invitation in the wallet.',
      pasteHint: 'Paste the whisper:// invitation from the wallet.',
      pastePlaceholder: 'Paste whisper:// connect=v1 invitation',
      pasteStatus: 'Ready to connect the wallet.',
      config: 'Connection details',
    },
    footer: { text: 'Connecting does not approve any request.' },
    config: () => ({
      title: 'Connection config',
      items: [
        { label: 'Nostr relays', value: relays.join(', ') },
        { label: 'Transport key', value: ercEndpoint?.session.publicKey ?? '(generated on pairing)' },
        { label: 'Methods', value: permissions.join(', ') },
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
      if (wallet.kind === 'ercx') {
        const endpoint = ercEndpoint;
        if (!endpoint) throw new Error('ERC-X endpoint is unavailable');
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
        renderErcXControls();
        renderRelays(true);
        return;
      }
    },
    onError: (error) => { log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`); },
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
  if (!selected) throw new Error('Wallet returned no account');
  const nextRpc = new Rpc(activeRequester, chainId);
  sessions.save({ connectedAt: Date.now() });
  sessionAccount = selected;
  sessionChain = chainId;
  sessionMethods = [...selectedMethods];
  rpc = nextRpc;
  setSessionUi(source, chainId, selected, undefined, sessionMethods);
  log(`Connected.\nChain: ${chainId}\nAccount: ${selected}`);
  personalSignButton.disabled = false;
  typedDataButton.disabled = false;
  sendTxButton.disabled = false;
  disconnectButton.disabled = false;
  if (selectedMethods.includes('evm_manifest') && selectedMethods.includes('eth_call')) {
    void refreshVaultContext(activeRequester, nextRpc, chainId, selected);
  }
}

/** Access-manifest approval and vault balance are optional after the session is active. */
async function refreshVaultContext(
  activeRequester: { request(request: EvmRequestArguments): Promise<unknown> },
  reader: Rpc,
  chainId: string,
  selected: string,
): Promise<void> {
  const abi = new EvmConnector(activeRequester, chainId);
  try {
    const ack = await abi.announce({
      v: 1,
      chainId,
      contracts: [{
        address: evmAddress,
        functions: [
          { signature: 'balanceOf(address)', kind: 'read', returns: 'uint256' },
          { signature: 'transfer(address,uint256)', kind: 'write' },
        ],
      }],
    });
    if (abi.acknowledged?.cid !== ack.cid) throw new Error('Access manifest acknowledgement unavailable');
    const balance = await reader.call({
      contract: evmAddress,
      function: 'balanceOf(address)',
      args: [selected],
    }, 'uint256');
    if (sessionAccount !== selected || sessionChain !== chainId) return;
    setSessionUi('ERC-X', chainId, selected, String(balance), sessionMethods);
    appendLog(`Vault balance: ${ethAmount(balance)} ETH`);
  } catch (error) {
    if (sessionAccount !== selected || sessionChain !== chainId) return;
    appendLog(`Vault context unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

connectButton.addEventListener('click', () => {
  reset();
  log('Choose dapp:// or whisper:// pairing…');
  for (const warning of relayPolicy.assert(relays).warnings) appendLog(warning);
  connectModal().open();
});

personalSignButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount) return;
  try {
    const signature = await requester.request({
      method: 'personal_sign',
      params: [`Example application login ${new Date().toISOString()}`, sessionAccount],
    });
    log(`personal_sign\n\n${String(signature)}`);
  } catch (error) {
    log(`personal_sign failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

typedDataButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount || !sessionChain) return;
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
    log(`eth_signTypedData_v4\n\n${String(signature)}`);
  } catch (error) {
    log(`Typed data failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

sendTxButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount || !sessionChain || !rpc) return;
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
    setSessionUi('ERC-X', sessionChain, sessionAccount,
      balance === undefined ? undefined : String(balance), sessionMethods);
    log(`eth_estimateGas: ${estimate}\neth_sendTransaction: ${hash}\nBalance: ${balance === undefined ? 'unavailable' : `${ethAmount(balance)} ETH`}`);
  } catch (error) {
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

applyTheme();
reset(false);
restoreDappNotice();
initSpa();
initPwa('dapp-connect-dapp');
