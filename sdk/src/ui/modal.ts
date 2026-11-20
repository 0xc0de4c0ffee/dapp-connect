import { decodeQrImage, drawQr, type QrOptions } from './qr.ts';
import { cssVariables, darkTheme, type SdkTheme } from './theme.ts';
import type { ConnectAction, Connector, Wallet, WalletGroup } from '../contracts.ts';

export interface ModalConfigItem { label: string; value: string }
export interface ModalConfig { title?: string; items: ModalConfigItem[] }
export type ModalSize = 'compact' | 'wide';
export type ModalLayout = 'list' | 'grid';
export interface ModalFooter { text: string; href?: string }

/** Host-facing copy. Every field has a sensible default. */
export interface ModalLabels {
  title: string;
  subtitle: string;
  config: string;
  close: string;
  back: string;
  connect: string;
  copy: string;
  copied: string;
  scan: string;
  preparing: string;
  connecting: string;
  waiting: string;
  connected: string;
  pastePlaceholder: string;
  pasteHint: string;
  walletHeading: string;
}

export interface ConnectModalOptions {
  groups: WalletGroup[];
  theme?: SdkTheme;
  qr?: QrOptions;
  title?: string;
  subtitle?: string;
  /** Optional app icon shown in the modal header. */
  iconUrl?: string;
  /** RainbowKit-style compact or wide modal. Default: compact. */
  size?: ModalSize;
  /** Wallet list direction. Wide modals default to grid. */
  layout?: ModalLayout;
  /** Show wallet descriptions. Default: true. */
  showDescriptions?: boolean;
  /** Optional footer link/text below the wallet list. */
  footer?: ModalFooter;
  labels?: Partial<ModalLabels>;
  /** Developer config shown behind the gear button. */
  config?: ModalConfig | (() => ModalConfig);
  showConfig?: boolean;
  /** UI-only pairing window for QR/paste flows; default 5 minutes. */
  pairingTtlMs?: number;
  /** Show a QR image file picker in paste mode; default true. */
  allowScan?: boolean;
  /** Defaults to true; closing after connection keeps the session. */
  closeOnConnected?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
  onAction?: (action: ConnectAction, wallet: Wallet) => void;
  onConnect?: (input: string | undefined, wallet: Wallet) => void;
  onConnected?: (result: unknown, wallet: Wallet) => void | Promise<void>;
  onError?: (error: unknown, wallet?: Wallet) => void;
}

const DEFAULT_LABELS: ModalLabels = {
  title: 'Connect a wallet',
  subtitle: 'Choose how to connect. Your wallet approves every request.',
  config: 'Config',
  close: 'Close',
  back: 'Back',
  connect: 'Connect',
  copy: 'Copy link',
  copied: 'Copied',
  scan: 'Scan QR image',
  preparing: 'Preparing…',
  connecting: 'Connecting…',
  waiting: 'Scan or copy the invitation. Waiting for the peer…',
  connected: 'Connected',
  pastePlaceholder: 'Paste a connection URI',
  pasteHint: 'Paste the connection link from the other side.',
  walletHeading: 'Continue in wallet',
};

const STYLE = `
.oc-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:20px;background:var(--oc-overlay);backdrop-filter:blur(var(--oc-blur-overlay));font-family:var(--oc-font-body);color:var(--oc-modal-text)}
.oc-modal{--oc-width:420px;width:min(var(--oc-width),100%);max-height:min(760px,calc(100vh - 40px));display:flex;flex-direction:column;overflow:hidden;background:var(--oc-modal-background);border:1px solid var(--oc-modal-border);border-radius:var(--oc-radius-modal);box-shadow:var(--oc-shadow-modal);outline:none}
.oc-modal[data-size="wide"]{--oc-width:720px}
.oc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 20px 14px;border-bottom:1px solid var(--oc-modal-border)}
.oc-brand{display:flex;align-items:center;gap:12px;min-width:0}
.oc-app-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;overflow:hidden;background:var(--oc-accent);color:var(--oc-accent-foreground);font-weight:850}
.oc-app-icon img{width:100%;height:100%;object-fit:cover}
.oc-title{margin:0;font-size:18px;line-height:1.2;letter-spacing:-.025em}
.oc-subtitle{margin:3px 0 0;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45}
.oc-head-actions{display:flex;align-items:center;gap:2px;flex:none}
.oc-config-button{appearance:none;border:0;background:transparent;color:var(--oc-modal-text-secondary);font-size:17px;cursor:pointer;padding:6px 8px;border-radius:8px}
.oc-close{appearance:none;border:0;background:transparent;color:var(--oc-modal-text-secondary);font-size:23px;line-height:1;cursor:pointer;padding:5px 8px;border-radius:8px}
.oc-config-button:hover,.oc-close:hover{background:var(--oc-option-hover);color:var(--oc-modal-text)}
.oc-body{padding:16px 20px 20px;overflow:auto}
.oc-group{margin:6px 0 0;color:var(--oc-modal-text-secondary);font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase}
.oc-list{display:grid;gap:8px;margin-top:10px}
.oc-list[data-layout="grid"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.oc-wallet{display:grid;grid-template-columns:42px minmax(0,1fr) 16px;align-items:center;gap:11px;width:100%;text-align:left;appearance:none;border:1px solid var(--oc-option-border);background:var(--oc-option-background);color:var(--oc-modal-text);border-radius:var(--oc-radius-option);padding:12px;cursor:pointer;box-shadow:var(--oc-shadow-option);transition:border-color .15s,background .15s,transform .15s}
.oc-wallet:hover{border-color:var(--oc-accent);background:var(--oc-option-hover);transform:translateY(-1px)}
.oc-wallet:disabled{opacity:.48;cursor:not-allowed}
.oc-wallet:disabled:hover{border-color:var(--oc-option-border);background:var(--oc-option-background);transform:none}
.oc-icon{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;color:#fff;font-weight:850;font-size:14px;flex:none;overflow:hidden}
.oc-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-copy{min-width:0}
.oc-wallet-name{display:block;font-weight:750;font-size:14px;line-height:1.25}
.oc-wallet-desc{display:block;color:var(--oc-modal-text-secondary);font-size:11px;line-height:1.35;margin-top:2px}
.oc-chevron{color:var(--oc-modal-text-secondary);font-size:18px;text-align:center}
.oc-footer{margin:0 20px 16px;padding-top:12px;border-top:1px solid var(--oc-modal-border);color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45}
.oc-footer a{color:var(--oc-accent);text-decoration:none;font-weight:700}
.oc-footer a:hover{text-decoration:underline}
.oc-flow-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.oc-flow-copy{min-width:0}
.oc-flow-name{display:block;font-weight:750;font-size:14px}
.oc-flow-sub{display:block;color:var(--oc-modal-text-secondary);font-size:12px;margin-top:1px}
.oc-status{display:flex;align-items:center;gap:8px;min-height:22px;margin:12px 0 0;color:var(--oc-modal-text-secondary);font-size:13px;line-height:1.4;white-space:pre-wrap}
.oc-status[data-error="true"]{color:var(--oc-error)}
.oc-spinner{width:14px;height:14px;border:2px solid var(--oc-option-border);border-top-color:var(--oc-accent);border-radius:50%;animation:oc-spin .8s linear infinite;flex:none}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-qr-frame{display:grid;place-items:center;padding:12px;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-qr);background:var(--oc-option-background)}
.oc-qr{display:block;width:min(230px,100%);height:auto;border-radius:calc(var(--oc-radius-qr) - 4px);background:#fff}
.oc-uri{width:100%;box-sizing:border-box;min-height:72px;resize:vertical;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);color:var(--oc-modal-text);padding:10px;font:12px/1.5 var(--oc-font-mono);margin-top:10px}
.oc-actions{display:flex;gap:8px;margin-top:10px}
.oc-button{appearance:none;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-button);background:var(--oc-button-background);color:var(--oc-button-text);padding:10px 14px;font:inherit;font-weight:750;cursor:pointer;box-shadow:var(--oc-shadow-button);transition:border-color .15s,transform .15s}
.oc-button:hover:not(:disabled){border-color:var(--oc-accent);transform:translateY(-1px)}
.oc-button.secondary{background:transparent;color:var(--oc-modal-text);box-shadow:none}
.oc-button:disabled{opacity:.5;cursor:not-allowed}
.oc-expiry{margin:8px 0 0;text-align:center;color:var(--oc-modal-text-secondary);font-size:12px;font-variant-numeric:tabular-nums}
.oc-copy{flex:1}
.oc-file{display:block;margin-top:10px;color:var(--oc-modal-text-secondary);font-size:12px}
.oc-config-list{display:grid;gap:8px;margin-top:12px}
.oc-config-row{display:grid;grid-template-columns:1fr 1.4fr;gap:12px;padding:9px 0;border-bottom:1px solid var(--oc-option-border);font-size:12px}
.oc-config-row span:first-child{color:var(--oc-modal-text-secondary)}
.oc-config-row span:last-child{text-align:right;word-break:break-all}
.oc-connected{display:grid;place-items:center;text-align:center;gap:8px;padding:18px 4px 8px}
.oc-check{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--oc-success) 16%,transparent);color:var(--oc-success);font-size:22px;font-weight:850}
.oc-connected strong{font-size:16px}
.oc-connected span{color:var(--oc-modal-text-secondary);font-size:12px}
@media(max-width:620px){.oc-list[data-layout="grid"]{grid-template-columns:1fr}.oc-overlay{padding:10px}.oc-modal{max-height:calc(100vh - 20px)}}
`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function initial(wallet: Wallet): string {
  return wallet.name.trim().slice(0, 1).toUpperCase() || 'W';
}

/**
 * Vanilla connect modal inspired by RainbowKit's compact/wide wallet-list flow.
 * It renders groups and delegates only prepare/connect/disconnect to connectors.
 */
export class ConnectModal {
  readonly #options: ConnectModalOptions;
  readonly #labels: ModalLabels;
  #root: HTMLDivElement | undefined;
  #connector: Connector | undefined;
  #wallet: Wallet | undefined;
  #body: HTMLElement | undefined;
  #configButton: HTMLButtonElement | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #connected = false;
  #generation = 0;
  #previousFocus: HTMLElement | undefined;
  #keydown: ((event: KeyboardEvent) => void) | undefined;
  #bodyOverflow = '';

  constructor(options: ConnectModalOptions) {
    if (!options.groups.length) throw new Error('At least one wallet group is required');
    if (options.pairingTtlMs !== undefined &&
        (!Number.isFinite(options.pairingTtlMs) || options.pairingTtlMs < 0)) {
      throw new Error('Pairing TTL must be a finite non-negative number');
    }
    this.#options = options;
    this.#labels = { ...DEFAULT_LABELS, ...options.labels };
  }

  get isOpen(): boolean {
    return this.#root !== undefined;
  }

  open(): void {
    if (this.#root) return;
    const theme = this.#options.theme ?? darkTheme();
    this.#previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    this.#bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const root = element('div', 'oc-overlay');
    root.setAttribute('role', 'presentation');
    root.style.cssText = Object.entries(cssVariables(theme))
      .map(([key, value]) => `${key}:${value}`).join(';');
    const style = element('style');
    style.textContent = STYLE;
    const modal = element('section', 'oc-modal');
    modal.dataset.size = this.#options.size ?? 'compact';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', this.#options.title ?? this.#labels.title);
    modal.tabIndex = -1;

    const head = element('header', 'oc-head');
    const brand = element('div', 'oc-brand');
    brand.append(this.#appIcon());
    const heading = element('div', 'oc-wallet-copy');
    heading.append(
      element('h2', 'oc-title', this.#options.title ?? this.#labels.title),
      element('p', 'oc-subtitle', this.#options.subtitle ?? this.#labels.subtitle),
    );
    brand.append(heading);
    const headActions = element('div', 'oc-head-actions');
    if (this.#options.config && this.#options.showConfig !== false) {
      const configButton = element('button', 'oc-config-button', '⚙');
      configButton.type = 'button';
      configButton.setAttribute('aria-label', this.#labels.config);
      configButton.addEventListener('click', () => this.#renderConfig(body));
      this.#configButton = configButton;
      headActions.append(configButton);
    }
    const close = element('button', 'oc-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', this.#labels.close);
    close.addEventListener('click', () => this.close());
    headActions.append(close);
    head.append(brand, headActions);

    const body = element('div', 'oc-body');
    modal.append(head, body);
    if (this.#options.footer) modal.append(this.#footer());
    root.append(style, modal);
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close();
    });
    this.#keydown = (event) => {
      if (event.key === 'Escape') this.close();
    };
    document.addEventListener('keydown', this.#keydown);
    document.body.append(root);
    this.#root = root;
    this.#body = body;
    this.#renderList(body);
    close.focus();
    this.#options.onOpen?.();
  }

  close(): void {
    if (!this.#root) return;
    // Invalidate async prepare/connect work before releasing the connector.
    this.#generation++;
    this.#configButton = undefined;
    const connector = this.#connector;
    const connected = this.#connected;
    this.#connector = undefined;
    this.#wallet = undefined;
    this.#connected = false;
    this.#clearTimer();
    if (!connected) void connector?.disconnect().catch(() => undefined);
    if (this.#keydown) document.removeEventListener('keydown', this.#keydown);
    this.#keydown = undefined;
    document.body.style.overflow = this.#bodyOverflow;
    this.#root?.remove();
    this.#root = undefined;
    if (this.#previousFocus?.isConnected && !this.#previousFocus.hidden) {
      this.#previousFocus.focus();
    }
    this.#previousFocus = undefined;
    this.#options.onClose?.();
  }

  destroy(): void {
    this.close();
  }

  #appIcon(): HTMLElement {
    const icon = element('span', 'oc-app-icon');
    if (this.#options.iconUrl) {
      const image = element('img');
      image.src = this.#options.iconUrl;
      image.alt = '';
      icon.append(image);
    } else {
      icon.textContent = (this.#options.title ?? 'C').trim().slice(0, 1).toUpperCase();
    }
    return icon;
  }

  #icon(wallet: Wallet): HTMLElement {
    const icon = element('span', 'oc-icon');
    icon.style.background = wallet.iconBackground;
    if (wallet.iconUrl) {
      const image = element('img');
      image.src = wallet.iconUrl;
      image.alt = '';
      icon.append(image);
    } else {
      icon.textContent = initial(wallet);
    }
    return icon;
  }

  #footer(): HTMLElement {
    const footer = element('div', 'oc-footer');
    const config = this.#options.footer!;
    if (config.href) {
      const link = element('a', '', config.text);
      link.href = config.href;
      link.target = '_blank';
      link.rel = 'noreferrer';
      footer.append(link);
    } else {
      footer.textContent = config.text;
    }
    return footer;
  }

  #cancelActive(): Wallet | undefined {
    this.#generation++;
    const connector = this.#connector;
    const wallet = this.#wallet;
    this.#connector = undefined;
    this.#wallet = undefined;
    this.#connected = false;
    this.#clearTimer();
    if (connector) void connector.disconnect().catch(() => undefined);
    return wallet;
  }

  #renderList(body: HTMLElement): void {
    this.#cancelActive();
    this.#body = body;
    if (this.#configButton) this.#configButton.disabled = false;
    body.replaceChildren();
    const layout = this.#options.layout ?? (this.#options.size === 'wide' ? 'grid' : 'list');
    for (const group of this.#options.groups) {
      body.append(element('div', 'oc-group', group.groupName));
      const list = element('div', 'oc-list');
      list.dataset.layout = layout;
      for (const wallet of group.wallets) {
        const button = element('button', 'oc-wallet');
        button.type = 'button';
        button.dataset.wallet = wallet.id;
        button.setAttribute('aria-label', wallet.name);
        button.title = wallet.description;
        const copy = element('span', 'oc-wallet-copy');
        copy.append(element('span', 'oc-wallet-name', wallet.name));
        if (this.#options.showDescriptions !== false) {
          copy.append(element('span', 'oc-wallet-desc', wallet.description));
        }
        button.append(this.#icon(wallet), copy, element('span', 'oc-chevron', '›'));
        if (wallet.disabled) button.disabled = true;
        button.addEventListener('click', () => { void this.#select(wallet, body); });
        list.append(button);
      }
      body.append(list);
    }
    body.querySelector<HTMLButtonElement>('.oc-wallet:not(:disabled)')?.focus();
  }

  #clearTimer(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #renderConfig(body: HTMLElement): void {
    this.#clearTimer();
    body.replaceChildren();
    const config = typeof this.#options.config === 'function'
      ? this.#options.config()
      : this.#options.config;
    if (!config) return this.#renderList(body);
    body.append(element('h3', 'oc-title', config.title ?? this.#labels.config));
    const list = element('div', 'oc-config-list');
    for (const item of config.items) {
      const row = element('div', 'oc-config-row');
      row.append(element('span', '', item.label), element('span', '', item.value));
      list.append(row);
    }
    body.append(list);
    const back = element('button', 'oc-button secondary', this.#labels.back);
    back.type = 'button';
    back.addEventListener('click', () => this.#renderList(body));
    body.append(back);
    back.focus();
  }

  #flowHead(wallet: Wallet, subtitle: string, body: HTMLElement, onBack?: () => void): void {
    const head = element('div', 'oc-flow-head');
    if (onBack) {
      const back = element('button', 'oc-config-button', '←');
      back.type = 'button';
      back.setAttribute('aria-label', this.#labels.back);
      back.addEventListener('click', onBack);
      head.append(back);
    }
    head.append(this.#icon(wallet));
    const copy = element('div', 'oc-flow-copy');
    copy.append(
      element('span', 'oc-flow-name', wallet.name),
      element('span', 'oc-flow-sub', subtitle),
    );
    head.append(copy);
    body.append(head);
  }

  #status(text: string, busy = false): HTMLElement {
    const status = element('div', 'oc-status');
    if (busy) status.append(element('span', 'oc-spinner'));
    status.append(element('span', '', text));
    return status;
  }

  async #select(wallet: Wallet, body: HTMLElement): Promise<void> {
    const generation = ++this.#generation;
    this.#clearTimer();
    if (this.#configButton) this.#configButton.disabled = true;
    this.#connector?.disconnect().catch(() => undefined);
    this.#connected = false;
    const connector = wallet.createConnector();
    this.#connector = connector;
    this.#wallet = wallet;
    body.replaceChildren();
    this.#flowHead(wallet, this.#labels.preparing, body);
    const status = this.#status(this.#labels.preparing, true);
    body.append(status);
    try {
      const action: ConnectAction = await connector.prepare?.() ?? { kind: 'none' };
      if (generation !== this.#generation) return;
      this.#options.onAction?.(action, wallet);
      if (action.kind === 'paste' || (action.kind === 'qr' && !action.uri)) {
        this.#renderPaste(body, status, generation, connector, wallet);
        return;
      }
      if (action.kind === 'qr' && action.uri) {
        this.#options.onConnect?.(action.uri, wallet);
        const pending = connector.connect(action.uri);
        // A QR/render failure must not leave a late connection alive or unhandled.
        void pending.catch(() => undefined);
        await this.#renderQr(body, wallet, action.uri, status);
        if (generation !== this.#generation) return;
        await this.#settle(pending, status, generation, connector);
        return;
      }
      if (action.kind === 'redirect' && action.uri) {
        status.replaceChildren(element('span', '', this.#labels.walletHeading));
        window.open(action.uri, '_blank', 'noopener,noreferrer');
        await this.#finish(connector, undefined, status, generation);
        return;
      }
      await this.#finish(connector, undefined, status, generation);
    } catch (error) {
      if (generation !== this.#generation) return;
      // Invalidate and close a connector that failed mid-flight.
      this.#generation++;
      void connector.disconnect().catch(() => undefined);
      this.#fail(error, status);
    }
  }

  #renderPaste(
    body: HTMLElement,
    status: HTMLElement,
    generation: number,
    connector: Connector,
    wallet: Wallet,
  ): void {
    this.#clearTimer();
    body.replaceChildren();
    this.#flowHead(wallet, this.#labels.pasteHint, body, () => this.#renderList(body));
    const input = element('textarea', 'oc-uri');
    input.placeholder = this.#labels.pastePlaceholder;
    input.setAttribute('aria-label', this.#labels.pastePlaceholder);
    const actions = element('div', 'oc-actions');
    const connect = element('button', 'oc-button oc-copy', this.#labels.connect);
    let scanGeneration = 0;
    connect.type = 'button';
    connect.addEventListener('click', () => {
      if (generation !== this.#generation) return;
      scanGeneration++;
      connect.disabled = true;
      status.removeAttribute('data-error');
      status.replaceChildren(element('span', 'oc-spinner'), element('span', '', this.#labels.connecting));
      void this.#finish(connector, input.value.trim(), status, generation);
    });
    actions.append(connect);
    body.append(input, actions, status);
    if (this.#options.allowScan !== false) {
      const label = element('label', 'oc-file', this.#labels.scan);
      const scan = element('input');
      scan.type = 'file';
      scan.accept = 'image/*';
      scan.setAttribute('aria-label', this.#labels.scan);
      scan.addEventListener('change', () => {
        const file = scan.files?.[0];
        if (!file) return;
        const currentScan = ++scanGeneration;
        connect.disabled = true;
        status.replaceChildren(element('span', 'oc-spinner'), element('span', '', 'Reading QR…'));
        void decodeQrImage(file).then((decoded) => {
          if (generation !== this.#generation || currentScan !== scanGeneration) return;
          input.value = decoded;
          connect.disabled = false;
          status.textContent = 'QR decoded. Review and connect.';
        }).catch((error) => {
          if (generation !== this.#generation || currentScan !== scanGeneration) return;
          connect.disabled = false;
          this.#fail(error, status);
        });
      });
      label.append(scan);
      body.append(label);
    }
    status.replaceChildren(element('span', '', this.#labels.pasteHint));
    input.focus();
  }

  async #renderQr(
    body: HTMLElement,
    wallet: Wallet,
    uri: string,
    status: HTMLElement,
  ): Promise<void> {
    this.#clearTimer();
    body.replaceChildren();
    this.#flowHead(wallet, this.#labels.waiting, body, () => this.#renderList(body));
    const frame = element('div', 'oc-qr-frame');
    const canvas = element('canvas', 'oc-qr');
    canvas.setAttribute('aria-label', 'Connection QR');
    frame.append(canvas);
    const input = element('textarea', 'oc-uri');
    input.value = uri;
    input.readOnly = true;
    input.setAttribute('aria-label', 'Connection URI');
    const actions = element('div', 'oc-actions');
    const copy = element('button', 'oc-button oc-copy', this.#labels.copy);
    copy.type = 'button';
    copy.addEventListener('click', () => {
      void navigator.clipboard?.writeText(uri).then(() => {
        copy.textContent = this.#labels.copied;
        setTimeout(() => { copy.textContent = this.#labels.copy; }, 1_500);
      }).catch(() => {
        input.focus();
        input.select();
      });
    });
    actions.append(copy);
    const expiry = element('p', 'oc-expiry', 'Expires in 05:00');
    body.append(frame, input, actions, expiry, status);
    status.replaceChildren(
      element('span', 'oc-spinner'),
      element('span', '', this.#labels.waiting),
    );
    this.#startExpiry(expiry, status);
    await drawQr(canvas, uri, this.#options.qr);
  }

  async #finish(
    connector: Connector,
    input: string | undefined,
    status: HTMLElement,
    generation: number,
  ): Promise<void> {
    if (generation !== this.#generation) return;
    if (this.#wallet) this.#options.onConnect?.(input, this.#wallet);
    try {
      await this.#settle(connector.connect(input), status, generation, connector);
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#generation++;
      void connector.disconnect().catch(() => undefined);
      this.#fail(error, status);
    }
  }

  async #settle(
    pending: Promise<unknown>,
    status: HTMLElement,
    generation: number,
    connector: Connector,
  ): Promise<void> {
    try {
      const result = await pending;
      if (generation !== this.#generation || connector !== this.#connector) {
        void connector.disconnect().catch(() => undefined);
        return;
      }
      this.#clearTimer();
      this.#connected = true;
      status.removeAttribute('data-error');
      const wallet = this.#wallet;
      if (wallet) await this.#options.onConnected?.(result, wallet);
      if (generation !== this.#generation || connector !== this.#connector) return;
      if (this.#options.closeOnConnected ?? true) {
        this.close();
        return;
      }
      this.#renderConnected(wallet);
    } catch (error) {
      if (generation !== this.#generation) {
        void connector.disconnect().catch(() => undefined);
        return;
      }
      const wallet = this.#cancelActive();
      this.#fail(error, status, wallet);
    }
  }

  #renderConnected(wallet?: Wallet): void {
    const body = this.#body;
    if (!body) return;
    if (this.#configButton) this.#configButton.disabled = true;
    body.replaceChildren();
    const card = element('div', 'oc-connected');
    card.append(
      element('div', 'oc-check', '✓'),
      element('strong', '', this.#labels.connected),
      element('span', '', wallet ? wallet.name : 'Wallet is ready.'),
    );
    const close = element('button', 'oc-button', this.#labels.close);
    close.type = 'button';
    close.addEventListener('click', () => this.close());
    body.append(card, close);
    close.focus();
  }

  #startExpiry(node: HTMLElement, status: HTMLElement): void {
    const ttl = this.#options.pairingTtlMs ?? 300_000;
    const expiresAt = Date.now() + ttl;
    const tick = (): void => {
      const remaining = Math.max(0, expiresAt - Date.now());
      const seconds = Math.ceil(remaining / 1_000);
      node.textContent = `Expires in ${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
      if (remaining > 0) return;
      const wallet = this.#cancelActive();
      node.textContent = 'Invitation expired';
      this.#fail(new Error('Invitation expired'), status, wallet);
    };
    this.#timer = setInterval(tick, 1_000);
    tick();
  }

  #fail(error: unknown, status: HTMLElement, wallet = this.#wallet): void {
    this.#clearTimer();
    status.dataset.error = 'true';
    status.replaceChildren(element('span', '', error instanceof Error ? error.message : String(error)));
    this.#options.onError?.(error, wallet);
    if (this.#body && !this.#body.querySelector('.oc-flow-head button')) {
      this.#body.append(this.#backButton());
    }
  }

  #backButton(): HTMLButtonElement {
    const back = element('button', 'oc-button secondary', this.#labels.back);
    back.type = 'button';
    back.addEventListener('click', () => this.#renderList(this.#body!));
    return back;
  }
}
