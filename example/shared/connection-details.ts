import type { UnknownRelayPolicy } from '@dapp-connect/sdk';
import type { DemoConfig } from './config.ts';
import type { ErcXView } from './ercx-view.ts';

export interface DetailRow {
  label: string;
  value: string;
}

function shortKey(value: string): string {
  return value.length > 24 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
}

export function transportKeyRows(input: {
  localKey?: string | undefined;
  inviteKey?: string | undefined;
  peerKey?: string | undefined;
}): DetailRow[] {
  const rows: DetailRow[] = [];
  const seen = new Set<string>();
  const add = (label: string, value?: string | undefined): void => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    rows.push({ label, value: shortKey(value) });
  };
  add('Your ephemeral key', input.localKey);
  add('Invitation key', input.inviteKey);
  add('Connected peer key', input.peerKey);
  return rows;
}

export function buildModalConfig(args: {
  side: 'dapp' | 'wallet';
  config: DemoConfig;
  view?: ErcXView | undefined;
  localKey?: string | undefined;
  peerKey?: string | undefined;
  inviteKey?: string | undefined;
  relays: readonly string[];
  methods: readonly string[];
  account?: string | undefined;
  relayPolicy?: { allowLocalhost: boolean; unknown: UnknownRelayPolicy } | undefined;
}): { title: string; items: DetailRow[] } {
  const { view, config } = args;
  const items: DetailRow[] = [];
  items.push({
    label: 'Direction',
    value: view
      ? `${view.direction} · role ${view.role}`
      : args.side === 'dapp'
        ? 'initiator · waiting for wallet'
        : 'choose accept or invite',
  });
  if (view) {
    items.push({ label: 'Profile', value: view.scheme });
    items.push({ label: 'Authority', value: view.authority });
    items.push({ label: 'Origin', value: view.origin ?? '(none)' });
    items.push({
      label: 'Chain',
      value: `eip155:${view.chainId} · 0x${view.chainId.toString(16)}`,
    });
    items.push({
      label: 'Envelope',
      value: `${view.envelope} · retention ${view.retention}s`,
    });
  } else {
    items.push({ label: 'Chain', value: `${config.caipChainId} · ${config.chainId}` });
    items.push({
      label: 'Envelope',
      value: `${config.ercxEnvelope} · retention ${config.ercxRetention}s`,
    });
  }
  const keys = transportKeyRows({
    localKey: args.localKey,
    inviteKey: args.inviteKey ?? view?.pubkey,
    peerKey: args.peerKey,
  });
  items.push(...keys);
  items.push({
    label: 'Relays',
    value: (view?.relays?.length ? view.relays : args.relays).join(', '),
  });
  items.push({
    label: 'Methods',
    value: (view?.methods?.length ? view.methods : args.methods).join(', '),
  });
  items.push({
    label: 'Manifest',
    value: view?.manifest ? `${view.manifest} (unverified)` : 'none',
  });
  items.push({
    label: 'PQ',
    value: view?.pq?.length
      ? `${view.pq.join(', ')}${view.pqDigest || view.pqk ? ' · Merkle root committed' : ''}`
      : 'classical (NIP-59)',
  });
  if (view?.expiry !== undefined) {
    items.push({ label: 'Expiry', value: new Date(view.expiry * 1000).toISOString() });
  }
  if (args.account) items.push({ label: 'Account', value: args.account });
  const policy = args.relayPolicy ?? { allowLocalhost: true, unknown: 'warn' as const };
  items.push({
    label: 'Relay policy',
    value: `unknown relays: ${policy.unknown} · localhost: ${policy.allowLocalhost ? 'allowed' : 'blocked'}`,
  });
  return { title: 'Connection details', items };
}
