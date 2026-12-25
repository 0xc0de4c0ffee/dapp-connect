import type { DemoConfig } from './config.ts';
import type { ErcXView } from './ercx-view.ts';
import type { UnknownRelayPolicy } from '@dapp-connect/sdk';

export interface RuntimeConfigInput {
  side: 'dapp' | 'wallet';
  config: DemoConfig;
  relays: readonly string[];
  activeRelays: readonly string[];
  localKey?: string | undefined;
  peerKey?: string | undefined;
  inviteKey?: string | undefined;
  view?: ErcXView | undefined;
  theme: 'light' | 'dark';
  providerMode?: 'read+sign' | 'signing-only' | undefined;
  passkey?: string | null | undefined;
  account?: { address: string; balance: string; nonce: string } | null | undefined;
  relayPolicy?: { allowLocalhost: boolean; unknown: UnknownRelayPolicy } | undefined;
}

export function buildRuntimeConfig(input: RuntimeConfigInput): Record<string, unknown> {
  const { config, view } = input;
  const invitationKey = input.inviteKey && input.inviteKey !== input.localKey
    ? input.inviteKey
    : null;
  return {
    app: input.side,
    chainId: config.chainId,
    caipChainId: config.caipChainId,
    contract: config.contract,
    authority: config.authority,
    walletAuthority: config.walletAuthority,
    manifest: {
      cid: config.manifestCid,
      configured: config.manifest ?? null,
      reference: view?.manifest ?? null,
      gateways: [...config.manifestGateways],
    },
    ...(config.manifest === undefined ? {} : { manifest: config.manifest }),
    ...(config.manifestGateway === undefined ? {} : { manifestGateway: config.manifestGateway }),
    relays: {
      configured: [...input.relays],
      active: [...input.activeRelays],
    },
    envelope: {
      profile: config.ercxEnvelope,
      retention: config.ercxRetention,
      compression: 'none',
    },
    timeouts: {
      connectMs: config.ercxConnectTimeoutMs,
      requestMs: config.ercxRequestTimeoutMs,
      idleMs: config.ercxIdleTimeoutMs,
    },
    transport: {
      localPubkey: input.localKey ?? null,
      peerPubkey: input.peerKey ?? null,
      invitationPubkey: invitationKey,
    },
    relayPolicy: input.relayPolicy ?? {
      allowLocalhost: true,
      unknown: 'warn',
    },
    ercx: view
      ? {
          direction: view.direction,
          role: view.role,
          scheme: view.scheme,
          authority: view.authority,
          origin: view.origin ?? null,
          chainId: view.chainId,
          relays: [...view.relays],
          methods: [...view.methods],
          manifest: view.manifest ?? null,
          envelope: view.envelope,
          retention: view.retention,
          expiry: view.expiry ?? null,
          pubkey: view.pubkey ?? null,
        }
      : null,
    theme: input.theme,
    ...(input.side === 'wallet'
      ? {
          providerMode: input.providerMode,
          passkey: input.passkey ?? null,
          keyStorage: 'none; passkey required for every signature',
          evmAddress: input.account?.address ?? null,
          balance: input.account?.balance ?? null,
          nonce: input.account?.nonce ?? null,
        }
      : {}),
  };
}

export function runtimeSummaryRows(
  runtime: Record<string, unknown>,
): Array<{ label: string; value: string }> {
  const config = runtime as {
    relays?: { configured?: string[]; active?: string[] };
    envelope?: { profile?: string; retention?: number };
    timeouts?: { connectMs?: number; requestMs?: number };
    transport?: { localPubkey?: string | null; peerPubkey?: string | null };
    ercx?: { direction?: string; authority?: string; origin?: string | null } | null;
    chainId?: string;
    contract?: string;
    manifest?: { cid?: string; configured?: string | null; reference?: string | null; gateways?: string[] };
  };
  const rows = [
    { label: 'Configured relays', value: (config.relays?.configured ?? []).join(', ') || '(none)' },
    {
      label: 'Envelope',
      value: `${config.envelope?.profile ?? '—'} · retention ${config.envelope?.retention ?? 0}s`,
    },
    {
      label: 'Timeouts',
      value: `${config.timeouts?.connectMs ?? 0}ms connect · ${config.timeouts?.requestMs ?? 0}ms request`,
    },
    { label: 'Chain', value: String(config.chainId ?? '—') },
    { label: 'Contract', value: String(config.contract ?? '—') },
    ...(config.manifest
      ? [{
          label: 'Manifest',
          value: `${String(config.manifest.cid)} · ${String(config.manifest.reference ?? config.manifest.configured ?? '(static path)')}`,
        }]
      : []),
    { label: 'Local ephemeral key', value: config.transport?.localPubkey ?? '(created on pairing)' },
    { label: 'Peer ephemeral key', value: config.transport?.peerPubkey ?? '(not connected)' },
    { label: 'Active relays', value: (config.relays?.active ?? []).join(', ') || '(none)' },
    { label: 'Session peer', value: config.ercx ? `${config.ercx.direction} · ${config.ercx.authority}` : 'none' },
  ];
  if ('providerMode' in runtime) {
    rows.push({ label: 'Provider mode', value: String(runtime.providerMode) });
  }
  if ('passkey' in runtime) {
    rows.push({ label: 'Passkey', value: String(runtime.passkey ?? 'none') });
  }
  return rows;
}
