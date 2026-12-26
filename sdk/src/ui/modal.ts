import { decodeQrImage, drawQr } from './qr.ts';
import { cssVariables, darkTheme } from './theme.ts';
import type { ConnectAction, Connector, Wallet } from '../contracts.ts';
import { DEFAULT_LABELS, type ConnectModalOptions, type ModalLabels } from './modal-types.ts';
import { MODAL_STYLE, element, initial } from './modal-dom.ts';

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
  #settling = false;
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
    style.textContent = MODAL_STYLE;
    const modal = element('section', 'oc-modal');
    modal.dataset.size = this.#options.size ?? 'compact';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.tabIndex = -1;

    const head = element('header', 'oc-head');
    const brand = element('div', 'oc-brand');
    brand.append(this.#appIcon());
    const heading = element('div', 'oc-wallet-copy');
    const title = element('h2', 'oc-title', this.#options.title ?? this.#labels.title);
    title.id = 'oc-modal-title';
    modal.setAttribute('aria-labelledby', title.id);
    heading.append(
      title,
      element('p', 'oc-subtitle', this.#options.subtitle ?? this.#labels.subtitle),
    );
    brand.append(heading);
    const headActions = element('div', 'oc-head-actions');
    if (this.#options.config && this.#options.showConfig !== false) {
      const configButton = element('button', 'oc-config-button', 'Details');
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
      if (event.key === 'Escape') {
        this.close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )].filter((node) => !node.hidden && node.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        modal.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !modal.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !modal.contains(active))) {
        event.preventDefault();
        first.focus();
      }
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
    const settling = this.#settling;
    this.#connector = undefined;
    this.#wallet = undefined;
    this.#connected = false;
    this.#settling = false;
    this.#clearTimer();
    if (!connected || settling) void connector?.disconnect().catch(() => undefined);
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

  #configSnapshot(): { title?: string; items: Array<{ label: string; value: string }> } | undefined {
    if (!this.#options.config) return undefined;
    return typeof this.#options.config === 'function'
      ? this.#options.config()
      : this.#options.config;
  }

  #configItems(config: { items: Array<{ label: string; value: string }> }): Array<{ label: string; value: string }> {
    const items: Array<{ label: string; value: string }> = [];
    const seen = new Set<string>();
    for (const item of config.items) {
      if (!item || typeof item.label !== 'string' || typeof item.value !== 'string') continue;
      const label = item.label.trim();
      const value = item.value.trim();
      if (!label || !value) continue;
      const key = `${label}\u0000${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ label, value });
      if (items.length >= 32) break;
    }
    return items;
  }

  #configList(config: { items: Array<{ label: string; value: string }> }): HTMLElement {
    const list = element('div', 'oc-config-list');
    for (const item of this.#configItems(config)) {
      const row = element('div', 'oc-config-row');
      row.append(element('span', '', item.label), element('span', '', item.value));
      list.append(row);
    }
    return list;
  }

  #inlineDetails(): HTMLElement | undefined {
    const config = this.#configSnapshot();
    if (!config || !this.#configItems(config).length) return undefined;
    const details = element('details', 'oc-inline-details');
    details.append(
      element('summary', '', `${config.title ?? this.#labels.config}`),
      this.#configList(config),
    );
    return details;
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

  #renderBadges(strip: HTMLElement): void {
    strip.replaceChildren();
    const values = typeof this.#options.badges === 'function'
      ? this.#options.badges()
      : (this.#options.badges ?? []);
    for (const badge of values) {
      if (badge.trim()) strip.append(element('span', 'oc-badge', badge.trim()));
    }
    strip.hidden = strip.childElementCount === 0;
  }

  #renderList(body: HTMLElement): void {
    this.#cancelActive();
    this.#body = body;
    if (this.#configButton) this.#configButton.disabled = false;
    body.replaceChildren();
    let badgeStrip: HTMLElement | undefined;
    if (this.#options.badges) {
      badgeStrip = element('div', 'oc-badges');
      this.#renderBadges(badgeStrip);
      body.append(badgeStrip);
    }
    if (this.#options.toggles?.length) {
      const toggles = element('div', 'oc-toggles');
      for (const toggle of this.#options.toggles) {
        const row = element('label', 'oc-toggle-row');
        const copy = element('span', 'oc-toggle-copy');
        copy.append(element('span', 'oc-toggle-label', toggle.label));
        if (toggle.description) copy.append(element('span', 'oc-toggle-desc', toggle.description));
        const input = element('input', 'oc-switch');
        input.type = 'checkbox';
        input.checked = toggle.checked;
        input.dataset.toggle = toggle.id;
        input.addEventListener('change', () => {
          toggle.checked = input.checked;
          toggle.onChange(input.checked);
          if (badgeStrip) this.#renderBadges(badgeStrip);
        });
        row.append(copy, input);
        toggles.append(row);
      }
      body.append(toggles);
    }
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
    const config = this.#configSnapshot();
    if (!config) return this.#renderList(body);
    body.append(element('h3', 'oc-title', config.title ?? this.#labels.config));
    body.append(this.#configList(config));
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
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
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
    this.#flowHead(wallet, wallet.description || this.#labels.preparing, body);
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
    const details = this.#inlineDetails();
    if (details) body.append(details);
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
    status.replaceChildren(element('span', '', this.#labels.pasteStatus));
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
    this.#flowHead(wallet, this.#labels.qrHint, body, () => this.#renderList(body));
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
    const details = this.#inlineDetails();
    if (details) body.append(details);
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
      status.replaceChildren(
        element('span', 'oc-spinner'),
        element('span', '', this.#labels.approving),
      );
      const wallet = this.#wallet;
      this.#settling = true;
      try {
        if (wallet) await this.#options.onConnected?.(result, wallet);
      } finally {
        this.#settling = false;
      }
      if (generation !== this.#generation || connector !== this.#connector) {
        void connector.disconnect().catch(() => undefined);
        return;
      }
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
    if (this.#configButton) this.#configButton.disabled = false;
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
