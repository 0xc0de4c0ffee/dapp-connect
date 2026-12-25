import { PUBLIC_RELAYS } from '@dapp-connect/sdk';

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

/** Render the configured relay plus the SDK curated public relay allowlist. */
export function renderRelayAllowlist(
  element: HTMLElement,
  configured: readonly string[],
  active: readonly string[] = [],
): void {
  const normalize = (value: string): string => {
    try { return new URL(value).href; } catch { return value; }
  };
  const activeSet = new Set(active.map(normalize));
  const seen = new Set<string>();
  const entries: Array<{ relay: string; source: string }> = [];
  for (const relay of configured) {
    const key = normalize(relay);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ relay, source: 'configured' });
  }
  for (const relay of PUBLIC_RELAYS) {
    const key = normalize(relay);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ relay, source: 'public allowlist' });
  }
  element.replaceChildren();
  for (const entry of entries) {
    const chip = document.createElement('span');
    chip.className = 'relay-chip';
    const isActive = activeSet.has(normalize(entry.relay));
    if (isActive) chip.classList.add('active');
    const dot = document.createElement('span');
    dot.className = 'relay-dot';
    dot.setAttribute('aria-hidden', 'true');
    const url = document.createElement('span');
    url.textContent = entry.relay;
    const source = document.createElement('small');
    source.textContent = isActive ? 'active' : entry.source;
    chip.append(dot, url, source);
    element.append(chip);
  }
}
