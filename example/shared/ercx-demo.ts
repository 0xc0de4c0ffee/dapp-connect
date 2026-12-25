/** Shared ERC-X example composition over the public SDK endpoints. */

import { ercxDisclosure, type ErcXDisclosure } from '@dapp-connect/sdk/connectors';
import type { ErcXDappConnectOptions, SessionState } from '@dapp-connect/sdk/evm';
import type { DemoConfig } from './config.ts';
import type { DemoManifestPreviewInput } from './manifest-preview.ts';
import type { ErcXView } from './ercx-view.ts';

export type DemoProfile = 'dapp' | 'whisper';

/** Endpoint options shared by both demo sides; enables NIP-11 policy discovery. */
export function ercXDemoOptions(
  config: DemoConfig,
  profile: DemoProfile,
  origin: string,
): ErcXDappConnectOptions {
  return {
    relays: [...config.nostrRelays],
    profile,
    chainId: config.chainNumber,
    origin,
    envelope: config.ercxEnvelope,
    retention: config.ercxRetention,
    connectTimeoutMs: config.ercxConnectTimeoutMs,
    requestTimeoutMs: config.ercxRequestTimeoutMs,
    idleTimeoutMs: config.ercxIdleTimeoutMs,
    relayInfo: true,
  };
}

/** Build display-only session context from an invitation without trusting it. */
export function ercXViewFromUri(
  uri: string,
  direction: ErcXView['direction'],
  methods?: string[],
  relays?: string[],
): ErcXView {
  const info: ErcXDisclosure = ercxDisclosure(uri, direction);
  return {
    direction,
    role: info.role,
    authority: info.authority,
    chainId: info.chainId,
    ...(info.origin === undefined ? {} : { origin: info.origin }),
    ...(info.manifest === undefined ? {} : { manifest: info.manifest }),
    relays: relays ?? info.relays,
    methods: methods ?? info.methods,
  };
}

/** Manifest preview input for the active session view, when it advertises one. */
export function ercXManifestInput(
  config: DemoConfig,
  view: ErcXView | undefined,
): DemoManifestPreviewInput | undefined {
  if (!view?.manifest) return undefined;
  return {
    manifest: view.manifest,
    ...(view.origin === undefined ? {} : { origin: view.origin }),
    ...(config.manifestGateway === undefined ? {} : { gateway: config.manifestGateway }),
  };
}

export interface SelectionEndpoint {
  readonly state: { readonly status: string };
  readonly session: { readonly selectedInbound: string[] };
}

/** Wait for the initiating side's directional selection without unbounded polling. */
export async function waitForInboundSelection(
  endpoint: SelectionEndpoint,
  timeoutMs = 2_500,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const selected = endpoint.session.selectedInbound;
    if (selected.length) return [...selected];
    if (endpoint.state.status !== 'active') return [];
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return [...endpoint.session.selectedInbound];
}

export interface ReconnectEndpoint extends SelectionEndpoint {
  readonly selectedOutbound: string[];
  select(methods: string[]): Promise<string[]>;
  reconnect(): Promise<SessionState>;
}

/** Ensure `session_reconnect` is selected, then rotate the example session key. */
export async function reconnectDemoSession(
  endpoint: ReconnectEndpoint,
): Promise<SessionState> {
  if (!endpoint.selectedOutbound.includes('session_reconnect')) {
    await endpoint.select([...endpoint.selectedOutbound, 'session_reconnect']);
  }
  return await endpoint.reconnect();
}
