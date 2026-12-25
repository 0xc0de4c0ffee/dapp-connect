import { PUBLIC_RELAYS, RelayPolicy } from '@dapp-connect/sdk';

export const DEMO_RELAY_POLICY = Object.freeze({
  allowLocalhost: true,
  unknown: 'warn' as const,
});

export function createDemoRelayPolicy(): RelayPolicy {
  return new RelayPolicy(DEMO_RELAY_POLICY);
}

function normalize(value: string): string {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

function isLocal(relay: string): boolean {
  try {
    const host = new URL(relay).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export type RelayTrustState = 'local' | 'public' | 'unknown' | 'rejected';

export interface RelayTrustRow {
  relay: string;
  source: 'configured' | 'allowlist';
  state: RelayTrustState;
  trustLabel: string;
  active: boolean;
  warning?: string;
}

const PUBLIC_SET = new Set(PUBLIC_RELAYS.map(normalize));

export function relayTrustRows(
  policy: RelayPolicy,
  configured: readonly string[],
  active: readonly string[] = [],
): RelayTrustRow[] {
  const activeSet = new Set(active.map(normalize));
  const seen = new Set<string>();
  const rows: RelayTrustRow[] = [];
  const add = (raw: string, source: RelayTrustRow['source']): void => {
    const key = normalize(raw);
    if (seen.has(key)) return;
    seen.add(key);
    const verdict = policy.check([raw]);
    let state: RelayTrustState;
    let warning: string | undefined;
    if (verdict.rejected.length) {
      state = 'rejected';
      warning = 'Rejected by the configured relay policy';
    } else if (isLocal(key)) {
      state = 'local';
    } else if (PUBLIC_SET.has(key)) {
      state = 'public';
    } else {
      state = 'unknown';
      warning = verdict.warnings[0] ?? 'Relay is outside the curated public allowlist';
    }
    const trustLabel = state === 'local'
      ? 'local development'
      : state === 'public'
        ? 'trusted public'
        : state === 'unknown'
          ? 'unknown · warned'
          : 'rejected';
    rows.push({
      relay: raw,
      source,
      state,
      trustLabel,
      active: activeSet.has(key),
      ...(warning === undefined ? {} : { warning }),
    });
  };
  for (const relay of configured) add(relay, 'configured');
  for (const relay of PUBLIC_RELAYS) add(relay, 'allowlist');
  return rows;
}

export function relayPolicySummary(policy: RelayPolicy, relays: readonly string[]): {
  allowed: string[];
  warnings: string[];
  rejected: string[];
} {
  const verdict = policy.check(relays);
  return {
    allowed: verdict.relays,
    warnings: verdict.warnings,
    rejected: verdict.rejected,
  };
}
