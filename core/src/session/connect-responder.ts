/** Inviter-side Connect validation, one-time claim, and relay intersection. */

import type { Channel } from '../transport/channel.ts';
import type { Envelope, Retention, SessionRequest } from '../wire/types.ts';
import type { SessionProfile } from '../profiles.ts';
import type { SessionConnectResult, SessionState } from './types.ts';
import { BurnedInvite, DropRequest } from '../errors.ts';
import { intersect } from './utils.ts';
import { parseConnectParams } from './handshake.ts';
import type { Pairing } from './pairing.ts';

export interface ConnectResponderContext {
  pairing: Pairing;
  status: SessionState['status'];
  localRelays: string[];
  role: string;
  envelope: Envelope;
  retention: Retention;
  profile: SessionProfile;
  connectTimeoutMs: number;
  channel: Channel;
  methods(): string[];
  setRemote(sender: string, role: string): void;
  updateOrigin(origin: string): void;
  setRelays(relays: string[]): void;
  resetToIdle(): void;
}

export async function acceptConnectRequest(
  context: ConnectResponderContext,
  sender: string,
  request: SessionRequest,
): Promise<SessionConnectResult> {
  const secret = context.pairing.inviteSecret;
  if (context.status !== 'connecting' || !secret) {
    throw new DropRequest('connect is not expected');
  }
  // Malformed, wrong-secret, expired, or mismatched connects drop silently:
  // an unauthenticated sender gets no oracle and no state change.
  const { role, relays: normalizedRelays, origin } = parseConnectParams(request.params, {
    secret,
    envelope: context.envelope,
    retention: context.retention,
    profile: context.profile,
    ...(context.pairing.inviteExpiry === undefined
      ? {}
      : { expiry: context.pairing.inviteExpiry }),
  });
  // Snapshot advertised methods before claim so a local failure cannot burn invite.
  const methods = context.methods();
  context.pairing.claim();
  try {
    context.setRemote(sender, role);
    if (origin !== undefined) context.updateOrigin(origin);
    let relays: string[];
    try {
      relays = intersect(context.localRelays, normalizedRelays);
    } catch {
      throw new BurnedInvite('relay intersection is empty');
    }
    context.setRelays(relays);
    const result: SessionConnectResult = {
      version: '1',
      role: context.role,
      envelope: context.envelope,
      retention: context.retention,
      relays,
      methods,
    };
    context.pairing.beginConfirmation(sender, {
      relays,
      chainId: context.pairing.connectChainId,
      role,
      methods,
    }, context.connectTimeoutMs, () => {
      if (context.status === 'connecting') context.resetToIdle();
    });
    return result;
  } catch (error) {
    throw error instanceof BurnedInvite
      ? error
      : new BurnedInvite(error instanceof Error ? error.message : 'connect failed');
  }
}
