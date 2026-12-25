import type { RelayPolicy } from '@dapp-connect/sdk';
import { createDemoRelayPolicy, relayTrustRows } from './relay-trust.ts';
import {
  defaultRelaySettings, parseRelaySettings, relaySettingsText, resetRelaySettings,
  saveRelaySettings, type RelaySettings, type SettingsStore,
} from './relay-settings.ts';

export interface ConfigRow {
  label: string;
  value: string;
}

/** Render structured configuration rows without injecting HTML. */
export function renderRows(element: HTMLElement, rows: readonly ConfigRow[]): void {
  element.replaceChildren();
  for (const row of rows) {
    const item = document.createElement('div');
    item.className = 'kv-row';
    const label = document.createElement('span');
    label.textContent = row.label;
    const value = document.createElement('strong');
    value.textContent = row.value;
    item.append(label, value);
    element.append(item);
  }
}

/** Render configured relays and the curated allowlist with trust state. */
export function renderRelayAllowlist(
  element: HTMLElement,
  configured: readonly string[],
  active: readonly string[] = [],
  policy: RelayPolicy = createDemoRelayPolicy(),
): void {
  const rows = relayTrustRows(policy, configured, active);
  element.replaceChildren();
  for (const entry of rows) {
    const chip = document.createElement('span');
    chip.className = `relay-chip ${entry.active ? 'active' : ''} state-${entry.state}`.trim();
    if (entry.warning) chip.title = entry.warning;
    chip.dataset.source = entry.source;
    chip.dataset.trust = entry.state;
    const dot = document.createElement('span');
    dot.className = 'relay-dot';
    dot.setAttribute('aria-hidden', 'true');
    const url = document.createElement('span');
    url.className = 'relay-url';
    url.textContent = entry.relay;
    const meta = document.createElement('small');
    meta.textContent = entry.active
      ? `active · ${entry.trustLabel}`
      : entry.source === 'configured'
        ? `configured · ${entry.trustLabel}`
        : entry.trustLabel;
    chip.append(dot, url, meta);
    element.append(chip);
  }
}

export interface RelaySettingsElements {
  input: HTMLTextAreaElement;
  unknown: HTMLSelectElement;
  allowLocalhost: HTMLInputElement;
  save: HTMLButtonElement;
  reset: HTMLButtonElement;
  status: HTMLElement;
}

export function bindRelaySettingsForm(args: {
  elements: RelaySettingsElements;
  store: SettingsStore;
  defaults: readonly string[];
  initial: RelaySettings;
  onChange: (settings: RelaySettings) => void;
}): void {
  let current = args.initial;
  const { elements } = args;
  const setStatus = (text: string, error = false): void => {
    elements.status.textContent = text;
    elements.status.classList.toggle('warn-inline', error);
    elements.status.classList.toggle('info', !error);
  };
  const render = (): void => {
    elements.input.value = relaySettingsText(current);
    elements.unknown.value = current.unknown;
    elements.allowLocalhost.checked = current.allowLocalhost;
  };
  elements.save.addEventListener('click', () => {
    try {
      const next = parseRelaySettings({
        text: elements.input.value,
        unknown: elements.unknown.value,
        allowLocalhost: elements.allowLocalhost.checked,
      });
      saveRelaySettings(args.store, next);
      current = next;
      render();
      args.onChange(next);
      setStatus('Saved. New invitations and connections use these relay settings.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  });
  elements.reset.addEventListener('click', () => {
    resetRelaySettings(args.store);
    current = defaultRelaySettings(args.defaults);
    render();
    args.onChange(current);
    setStatus('Restored the default relay settings.');
  });
  render();
}
