/** Inviter-side Connect validation, one-time claim, and relay intersection. */

import type { Channel } from '../transport/channel.ts';
import { encodeBase64Url } from '../wire/base64url.ts';
import {
  pqKeyDigestHex,
  pqMerkleProofHex,
  type PqConnectOffer,
  type PqKeyPair,
  type PqSuite,
} from '../wire/pq.ts';
import type { Envelope, Retention, SessionRequest } from '../wire/types.ts';
import type { SessionProfile } from '../profiles.ts';
import type { PqPolicy, SessionConnectResult, SessionState } from './types.ts';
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
  pqSuites?: readonly PqSuite[];
  pqPolicy?: PqPolicy;
  pqInvitePairs?: ReadonlyMap<PqSuite, PqKeyPair>;
  selectPqInvite?: (suite: PqSuite) => void;
  clearPqInvite?: () => void;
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
  const { role, relays: normalizedRelays, origin, pq } = parseConnectParams(request.params, {
    secret,
    envelope: context.envelope,
    retention: context.retention,
    profile: context.profile,
    ...(context.pairing.inviteExpiry === undefined
      ? {}
      : { expiry: context.pairing.inviteExpiry }),
  });
  let pqReply: PqConnectOffer | undefined;
  if (pq === undefined && context.pqPolicy === 'required') {
    throw new DropRequest('pq is required');
  }
  if (pq !== undefined) {
    if (context.envelope === 'nip44') {
      throw new DropRequest('pq requires nip59 envelope');
    }
    const chosenPair = context.pqInvitePairs?.get(pq.suite);
    if (!context.pqSuites?.includes(pq.suite) || !chosenPair) {
      throw new DropRequest('pq suite is not offered');
    }
    const chosenIndex = context.pqSuites.indexOf(pq.suite);
    let proof: string[] | undefined;
    if (context.pqSuites.length > 1) {
      const leaves: string[] = [];
      for (const suite of context.pqSuites) {
        const pair = context.pqInvitePairs?.get(suite);
        if (!pair) throw new DropRequest('pq suite is not offered');
        leaves.push(pqKeyDigestHex(suite, pair.publicKey));
      }
      proof = pqMerkleProofHex(leaves, chosenIndex);
    }
    // Reveal the inviter's URI-committed ML-KEM public key (plus O(log2 N)
    // Merkle proof for multi-suite URIs); responder verifies against the
    // 64-byte URI root and returns ciphertext inside `session_capabilities`.
    pqReply = {
      suite: pq.suite,
      ek: encodeBase64Url(chosenPair.publicKey),
      ...(proof === undefined ? {} : { proof }),
    };
  }
  // Snapshot advertised methods before claim so a local failure cannot burn invite.
  const methods = context.methods();
  context.pairing.claim();
  try {
    if (pq === undefined) context.clearPqInvite?.();
    else context.selectPqInvite?.(pq.suite);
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
      ...(pqReply === undefined ? {} : { pq: pqReply }),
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
