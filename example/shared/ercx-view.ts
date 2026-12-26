/**
 * Display-only ERC-X session context shared by the demo dapp and wallet.
 * Nothing here grants authority; transport keys remain the only authentication.
 */

export interface ErcXView {
  direction: 'initiator' | 'responder';
  role: string;
  scheme: 'dapp' | 'whisper';
  authority: string;
  chainId: number;
  origin?: string;
  manifest?: string;
  relays: string[];
  methods: string[];
  envelope: 'nip59' | 'nip44';
  retention: number;
  expiry?: number;
  pubkey?: string;
  pq?: string[];
  pqDigest?: string;
  pqk?: string;
}

/** Display-only host comparison. A warning here never grants or denies authority. */
export function ercXOriginMismatch(view: ErcXView): string | undefined {
  if (!view.origin) return undefined;
  const authority = view.authority.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(authority)) return undefined;
  // ENS-style names do not imply an HTTPS origin; never warn as if they did.
  if (/\.(?:eth|wei|gwei)$/.test(authority)) return undefined;
  try {
    const originHost = new URL(view.origin).hostname.toLowerCase();
    if (originHost === authority) return undefined;
    return `Authority host ${authority} differs from origin host ${originHost}. Display context only — not authorization.`;
  } catch {
    return undefined;
  }
}

export function ercXConfigItems(
  view: ErcXView | undefined,
): Array<{ label: string; value: string }> {
  if (!view) return [];
  const mismatch = ercXOriginMismatch(view);
  return [
    {
      label: 'Direction',
      value: `${view.direction} · role ${view.role}`,
    },
    { label: 'Profile', value: view.scheme },
    { label: 'Authority', value: view.authority },
    { label: 'Origin', value: view.origin ?? '(none)' },
    { label: 'Chain', value: `eip155:${view.chainId} · 0x${view.chainId.toString(16)}` },
    {
      label: 'Envelope',
      value: `${view.envelope} · retention ${view.retention}s`,
    },
    { label: 'Relays', value: view.relays.length ? view.relays.join(', ') : '(none)' },
    {
      label: 'Methods',
      value: view.methods.length
        ? `${view.methods.join(', ')} (transport selection only)`
        : '(none selected)',
    },
    {
      label: 'Manifest',
      value: view.manifest
        ? `${view.manifest} (unverified preview only; not authorization)`
        : 'none (nothing fetched or trusted)',
    },
    ...(view.expiry === undefined
      ? []
      : [{ label: 'Expiry', value: new Date(view.expiry * 1000).toISOString() }]),
    ...(view.pubkey === undefined ? [] : [{ label: 'Invitation key', value: view.pubkey }]),
    ...(mismatch ? [{ label: 'Origin warning', value: mismatch }] : []),
  ];
}
