/** Shared ERC-X example composition over the public SDK endpoints. */

import { ercxDisclosure, type ErcXDisclosure } from '@dapp-connect/sdk/connectors';
import type { ErcXDappConnectOptions, SessionState } from '@dapp-connect/sdk/evm';
import type { DemoConfig } from './config.ts';
import { demoManifestRelativePath } from './demo-manifest.ts';
import type { DemoManifestPreviewInput } from './manifest-preview.ts';
import type { ErcXView } from './ercx-view.ts';

export type DemoProfile = 'dapp' | 'whisper';

/** Endpoint options shared by both example sides; enables NIP-11 policy discovery. */
export function ercXDemoOptions(
  config: DemoConfig,
  profile: DemoProfile,
  origin: string,
  relays: readonly string[] = config.nostrRelays,
): ErcXDappConnectOptions {
  return {
    relays: [...relays],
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
    scheme: info.scheme,
    authority: info.authority,
    chainId: info.chainId,
    ...(info.origin === undefined ? {} : { origin: info.origin }),
    ...(info.manifest === undefined ? {} : { manifest: info.manifest }),
    relays: relays ?? info.relays,
    methods: methods ?? info.methods,
    envelope: info.envelope,
    retention: info.retention ?? 0,
    ...(info.expiry === undefined ? {} : { expiry: info.expiry }),
    ...(info.pubkey === undefined ? {} : { pubkey: info.pubkey }),
    ...(info.pq === undefined ? {} : { pq: [...info.pq] }),
    ...(info.pqDigest === undefined ? {} : { pqDigest: info.pqDigest }),
    ...(info.pqk === undefined ? {} : { pqk: info.pqk }),
  };
}

/** Manifest preview input for the active session view, when it advertises one. */
export function ercXManifestInput(
  config: DemoConfig,
  view: ErcXView | undefined,
  href?: string,
): DemoManifestPreviewInput | undefined {
  if (!view?.manifest) return undefined;
  const fallback = href === undefined ? undefined : demoManifestRelativePath(href);
  return {
    manifest: view.manifest,
    ...(view.origin === undefined ? {} : { origin: view.origin }),
    ...(config.manifestGateway === undefined ? {} : { gateway: config.manifestGateway }),
    gateways: [...config.manifestGateways],
    ...(fallback === undefined ? {} : { fallbackManifest: fallback }),
  };
}

export interface SelectionEndpoint {
  readonly state: { readonly status: string };
  readonly session: {
    readonly selectedInbound: string[];
    onInboundSelect?: (listener: (methods: string[]) => void) => () => void;
  };
}

/** Wait for the initiating side's directional selection (event-driven when supported). */
export async function waitForInboundSelection(
  endpoint: SelectionEndpoint,
  timeoutMs = 2_500,
): Promise<string[]> {
  const initial = endpoint.session.selectedInbound;
  if (initial.length) return [...initial];
  if (endpoint.state.status !== 'active') return [];
  if (typeof endpoint.session.onInboundSelect === 'function') {
    return await new Promise<string[]>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined;
      const finish = (methods: string[]): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        unsubscribe?.();
        resolve(methods);
      };
      unsubscribe = endpoint.session.onInboundSelect!((methods) => {
        if (methods.length) finish([...methods]);
      });
      // Re-check after subscribing in case selection arrived before listener registration.
      const current = endpoint.session.selectedInbound;
      if (current.length) {
        finish([...current]);
        return;
      }
      timer = setTimeout(() => finish([...endpoint.session.selectedInbound]), timeoutMs);
    });
  }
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
