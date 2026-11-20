import { ErcXDappConnect, EvmConnector } from '@dapp-connect/sdk/evm';
import { assertEvmAccounts, assertEvmChainId, type EvmRequestArguments } from 'dapp-connect';
import { generateSecretKey, NostrConnectPeer } from '@dapp-connect/sdk/nostrconnect';
import { walletConnectDapp } from '../../shared/wc-local.ts';
import {
  demoConfig, DEMO_PERMISSIONS, publicDemoConfig,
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
  Rpc,
  persist,
  RelayPolicy,
  group,
  link,
  qr,
  ercx,
  ercxAccept,
  ercxDisclosure,
  walletConnect as walletConnectOption,
  darkTheme,
  lightTheme,
  request as evmRequest,
  web,
  type DappInfo,
} from '@dapp-connect/sdk';

const relay = demoConfig.nostrRelayUrl;
const relayPolicy = new RelayPolicy({ allowLocalhost: true, unknown: 'warn' });
const evmAddress = demoConfig.contract;
const qrLogo = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="16" fill="#0f172a"/>' +
  '<path d="M18 32h28M32 18v28" stroke="#60a5fa" stroke-width="6" stroke-linecap="round"/>' +
  '</svg>',
)}`;

const permissions = [...DEMO_PERMISSIONS];

const dapp: DappInfo = {
  id: 'dapp-connect',
  name: 'Example dapp',
  url: location.origin,
};

const prefs = web('dapp-connect-demo');
const status = document.querySelector<HTMLPreElement>('#status');
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const config = document.querySelector<HTMLPreElement>('#config')!;
const relayStatus = document.querySelector<HTMLPreElement>('#relay-status')!;
const logs = document.querySelector<HTMLPreElement>('#logs')!;
const signButton = document.querySelector<HTMLButtonElement>('#sign')!;
const connectButton = document.querySelector<HTMLButtonElement>('#connect')!;
const walletChip = document.querySelector<HTMLSpanElement>('#wallet-chip')!;
const heroChain = document.querySelector<HTMLElement>('#hero-chain')!;
const requestState = document.querySelector<HTMLElement>('#request-state')!;
const { append: appendLog, log } = createDemoLogger({ logs, status, requestState });
const network = document.querySelector<HTMLSpanElement>('#network')!;
const account = document.querySelector<HTMLDivElement>('#account')!;
const balanceEl = document.querySelector<HTMLDivElement>('#balance')!;
const sessionState = document.querySelector<HTMLSpanElement>('#session-state')!;
const sessionSource = document.querySelector<HTMLElement>('#session-source')!;
const sessionAccountEl = document.querySelector<HTMLElement>('#session-account')!;
const permissionChips = document.querySelector<HTMLDivElement>('#permissions')!;
const personalSignButton = document.querySelector<HTMLButtonElement>('#personal-sign')!;
const typedDataButton = document.querySelector<HTMLButtonElement>('#typed-data')!;
const sendTxButton = document.querySelector<HTMLButtonElement>('#send-tx')!;
const disconnectButton = document.querySelector<HTMLButtonElement>('#disconnect')!;
let peer: NostrConnectPeer | undefined;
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

const ercXPanel = document.createElement('section');
ercXPanel.className = 'panel';
ercXPanel.style.marginBottom = '20px';
ercXPanel.innerHTML = `
  <div class="card-head">
    <div><h2>ERC-X session</h2><div class="subhead">Reconnect control and disclosure context. Metadata is not authorization.</div></div>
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
    <button id="ercx-reconnect" type="button" disabled>Reconnect ERC-X</button>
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
let manifestPreviewToken = 0;

function ercXDirection(walletId: string): 'initiator' | 'responder' {
  return walletId === 'ercx-accept' ? 'responder' : 'initiator';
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

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  themeButton.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  renderConfig(peer);
}

function renderRelays(active?: 'nostr' | 'wc'): void {
  relayStatus.textContent = `Nostr  ${demoConfig.nostrRelayUrl}  ${active === 'nostr' ? 'ACTIVE' : 'idle'}\nWC     ${demoConfig.walletConnectRelayUrl}  ${active === 'wc' ? 'ACTIVE' : 'idle'} (${demoConfig.walletConnectMode})`;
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

function setSessionUi(source: string | undefined, chain?: string, address?: string, balance?: string): void {
  network.textContent = chain ? `Chain ${chain}` : 'Not connected';
  heroChain.textContent = chain ? `Chain ${chain}` : 'Not connected';
  sessionState.textContent = source ?? 'Idle';
  sessionSource.textContent = source ?? '—';
  sessionAccountEl.textContent = address ? `${address.slice(0, 10)}…${address.slice(-6)}` : '—';
  account.textContent = address ? `${address.slice(0, 10)}…${address.slice(-6)}` : 'Connect a wallet to load the account.';
  balanceEl.textContent = balance !== undefined ? `${ethAmount(balance)} ETH` : '—';
  connectButton.hidden = Boolean(source);
  walletChip.hidden = !address;
  walletChip.textContent = address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '—';
  permissionChips.replaceChildren();
  if (!source) return;
  for (const permission of permissions) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = permission;
    permissionChips.append(chip);
  }
}

function renderConfig(current?: NostrConnectPeer): void {
  config.textContent = JSON.stringify({
    ...publicDemoConfig(demoConfig),
    transportPubkey: current?.publicKey ?? '(generated when Connect is clicked)',
    activeRelays: current?.relays ?? [relay],
    pairing: current?.pairing ?? 'client',
    standardNip46: { envelope: 'direct', compression: 'none' },
    ercX: {
      envelope: demoConfig.ercxEnvelope,
      retention: demoConfig.ercxRetention,
      idleTimeoutMs: demoConfig.ercxIdleTimeoutMs,
      compression: 'none',
    },
    relayPolicy: 'known public + localhost; unknown = warn',
    ercx: ercXView ?? 'not used',
    theme,
  }, null, 2);
  renderRelays();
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
  signButton.disabled = true;
  personalSignButton.disabled = true;
  typedDataButton.disabled = true;
  sendTxButton.disabled = true;
  disconnectButton.disabled = true;
  sessionAccount = undefined;
  sessionChain = undefined;
  rpc = undefined;
  requester = undefined;
  ercXView = undefined;
  ercXUri = undefined;
  ercXEndpoint = undefined;
  setSessionUi(undefined);
  renderConfig();
  renderErcXControls();
  void refreshManifestPreview();
  appendLog('Wallet disconnect / new session ready.');
}

function createDappPeer(secretKey = generateSecretKey()): NostrConnectPeer {
  peer?.close();
  const relayVerdict = relayPolicy.assert([relay]);
  for (const warning of relayVerdict.warnings) appendLog(warning);
  const created = new NostrConnectPeer({
    pairing: 'client',
    relays: [relay],
    metadata: { name: dapp.name, url: dapp.url },
    permissions,
    secretKey,
  });
  peer = created;
  renderConfig(created);
  appendLog(`Generated client key ${created.publicKey.slice(0, 12)}… on Connect`);
  return created;
}

function connectModal(current: NostrConnectPeer): ConnectModal {
  let ercEndpoint: ErcXDappConnect | undefined;
  const createErcEndpoint = (profile: 'dapp' | 'whisper'): ErcXDappConnect => {
    const endpoint = new ErcXDappConnect({
      relays: [relay], profile, chainId: demoConfig.chainNumber, origin: location.origin,
      envelope: demoConfig.ercxEnvelope,
      retention: demoConfig.ercxRetention,
      idleTimeoutMs: demoConfig.ercxIdleTimeoutMs,
    });
    ercEndpoint = endpoint;
    ercXEndpoint = endpoint;
    return endpoint;
  };
  const wcProvider = walletConnectDapp({
    caipChainId: demoConfig.caipChainId,
    onLog: appendLog,
  });
  const groups = group('Connect', [
    ercx(() => createErcEndpoint('dapp'), {
      authority: demoConfig.authority, chainId: demoConfig.chainNumber,
      origin: location.origin, methods: permissions,
      ...(demoConfig.manifest === undefined ? {} : { manifest: demoConfig.manifest }),
    }),
    ercxAccept(() => createErcEndpoint('whisper'), {
      name: 'ERC-X link',
      description: 'Accept a wallet-created whisper:// connect=v1 invitation',
    }),
    qr(current, { kind: 'nostrconnect' }),
    link(current, {
      kind: 'bunker',
      description: 'Paste a wallet bunker:// link',
    }),
    walletConnectOption(wcProvider, {
      metadata: { name: dapp.name, url: dapp.url },
      relayUrl: demoConfig.walletConnectRelayUrl,
      ...(demoConfig.walletConnectProjectId ? { projectId: demoConfig.walletConnectProjectId } : {}),
      chains: [demoConfig.caipChainId],
    }),
  ]);
  return new ConnectModal({
    theme: theme === 'dark' ? darkTheme() : lightTheme(),
    groups,
    size: 'wide',
    title: 'Connect to Nebula Vault',
    subtitle: 'Choose a wallet flow. The wallet stays in control of keys and approvals.',
    iconUrl: qrLogo,
    footer: { text: `Dapp Connect demo · WC ${demoConfig.walletConnectMode}` },
    config: () => ({
      title: 'Connection config',
      items: [
        { label: 'Relay', value: relay },
        { label: 'WC relay', value: demoConfig.walletConnectRelayUrl },
        { label: 'WC mode', value: demoConfig.walletConnectMode },
        { label: 'Transport', value: current.publicKey },
        { label: 'Permissions', value: permissions.join(', ') },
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
    onConnected: async (result, wallet) => {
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
          undefined,
          `0x${BigInt(ercXView?.chainId ?? demoConfig.chainNumber).toString(16)}`,
        );
        requester = activeRequester;
        disconnectActive = () => endpoint.close();
        renderErcXControls();
        renderRelays('nostr');
        return;
      }
      if (wallet.kind === 'walletconnect') {
        const session = result as { accounts?: string[]; chainId?: string };
        if (!wcProvider.request) throw new Error('WalletConnect adapter cannot serve requests');
        const activeRequester = { request: (request: EvmRequestArguments) => wcProvider.request!(request) };
        await finishConnecting(activeRequester, 'WalletConnect', session.accounts?.[0]);
        requester = activeRequester;
        disconnectActive = () => wcProvider.disconnect();
        renderRelays('wc');
        return;
      }
      const activeRequester = { request: (request: EvmRequestArguments) => evmRequest(current, request) };
      await finishConnecting(activeRequester, 'Nostr Connect', undefined, current);
      requester = activeRequester;
      disconnectActive = undefined;
      renderRelays('nostr');
    },
    onError: (error) => { log(`Connection failed: ${error instanceof Error ? error.message : String(error)}`); },
  });
}

async function finishConnecting(
  activeRequester: { request(request: EvmRequestArguments): Promise<unknown> },
  source: string,
  knownAccount?: string,
  activePeer?: NostrConnectPeer,
  knownChain?: string,
): Promise<void> {
  signButton.disabled = true;
  personalSignButton.disabled = true;
  typedDataButton.disabled = true;
  sendTxButton.disabled = true;
  const chainReader = new Rpc(activeRequester);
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
  const abi = new EvmConnector(activeRequester, chainId);
  let balance: unknown = undefined;
  try {
    await abi.announce({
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
    balance = await nextRpc.call({
      contract: evmAddress,
      function: 'balanceOf(address)',
      args: [selected],
    }, 'uint256');
  } catch (error) {
    log(`Read provider unavailable; continuing without balance: ${error instanceof Error ? error.message : String(error)}`);
  }
  const nostrActive = activePeer?.state?.status === 'active';
  const pubkeyLine = nostrActive ? `User pubkey: ${await activePeer.request('get_public_key')}\n` : '';

  sessions.save({ connectedAt: Date.now() });
  sessionAccount = selected;
  sessionChain = chainId;
  rpc = nextRpc;
  setSessionUi(source, chainId, selected, balance === undefined ? undefined : String(balance));
  const heading = source === 'WalletConnect' ? 'Connected via WalletConnect.' : 'Connected.';
  log(`${heading} ${pubkeyLine}Chain: ${chainId}\nAccounts: ${accounts.join(', ')}\nBalance: ${balance === undefined ? 'unavailable' : `${ethAmount(balance)} ETH`}`);
  signButton.disabled = !nostrActive;
  personalSignButton.disabled = false;
  typedDataButton.disabled = false;
  sendTxButton.disabled = false;
  disconnectButton.disabled = false;
}

connectButton.addEventListener('click', () => {
  reset();
  log('Choose a connection method…');
  connectModal(createDappPeer()).open();
});

personalSignButton.addEventListener('click', async () => {
  if (!requester || !sessionAccount) return;
  try {
    const signature = await requester.request({
      method: 'personal_sign',
      params: [`Nebula Vault login ${new Date().toISOString()}`, sessionAccount],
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
        name: 'Nebula Vault',
        version: '1',
        chainId: Number(BigInt(sessionChain)),
        verifyingContract: evmAddress,
      },
      message: {
        title: 'Nebula Vault demo',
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
    setSessionUi(sessionState.textContent ?? 'Connected', sessionChain, sessionAccount,
      balance === undefined ? undefined : String(balance));
    log(`eth_estimateGas: ${estimate}\neth_sendTransaction: ${hash}\nBalance: ${balance === undefined ? 'unavailable' : `${ethAmount(balance)} ETH`}`);
  } catch (error) {
    log(`Transaction failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

signButton.addEventListener('click', async () => {
  if (!peer) return;
  try {
    const raw = await peer.request('sign_event', [JSON.stringify({
      kind: 1,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: `Signed by Nebula Vault at ${new Date().toLocaleTimeString()}`,
    })]);
    log(`Signed event\n\n${JSON.stringify(JSON.parse(raw), null, 2)}`);
  } catch (error) {
    log(`Signing failed: ${error instanceof Error ? error.message : String(error)}`);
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
    await ercXEndpoint.select([...ercXEndpoint.selectedOutbound, 'session_reconnect']);
    const state = await ercXEndpoint.reconnect();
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
