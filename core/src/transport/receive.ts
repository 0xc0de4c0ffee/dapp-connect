/** Shared outer-event verification and decryption for live and stored reads. */

import { verifyEvent, type Event } from 'nostr-tools';
import { utf8Size } from '../common/util.ts';
import type { Envelope, Retention } from '../wire/types.ts';
import {
  openEvent,
  outerExpiration,
  relayEventWithinLimits,
  validDirectTimestamp,
  validTimestamp,
} from '../wire/envelope.ts';
import type { RelayLimits } from '../wire/limits.ts';
import type { ReceiveMetadata } from './channel.ts';

export interface IncomingEventOptions {
  secretKey: Uint8Array;
  publicKey: string;
  event: Event;
  envelope: Envelope;
  retention: Retention;
  kind: number;
  now: number;
  limits: RelayLimits;
  maxJsonBytes: number;
}

export interface OpenedIncomingEvent {
  sender: string;
  plaintext: string;
  metadata: ReceiveMetadata;
}

/**
 * Verify outer fields/signature before decrypting, enforce limits/expiry, and
 * return authenticated metadata. Invalid events return undefined.
 */
export function openIncomingEvent(options: IncomingEventOptions): OpenedIncomingEvent | undefined {
  const { secretKey, publicKey, event, envelope, retention, kind, now, limits, maxJsonBytes } = options;
  const fresh = envelope === 'nip44'
    ? validDirectTimestamp(event.created_at, now)
    : validTimestamp(event.created_at, now);
  // Never trust a cached verification flag on mutable relay-supplied objects.
  const signed = {
    id: event.id,
    pubkey: event.pubkey,
    created_at: event.created_at,
    kind: event.kind,
    tags: event.tags,
    content: event.content,
    sig: event.sig,
  };
  if (!verifyEvent(signed) || event.kind !== kind || !fresh ||
      !relayEventWithinLimits(event, limits) ||
      event.tags.length > limits.maxEventTags) return undefined;
  const expiration = outerExpiration(event, publicKey, envelope, retention, now);
  if (expiration === null) return undefined;
  try {
    const opened = openEvent({ secretKey, envelope, event, now });
    if (expiration !== undefined && expiration !== opened.createdAt + retention) return undefined;
    if (utf8Size(opened.plaintext) > maxJsonBytes) return undefined;
    return {
      sender: opened.senderPubkey,
      plaintext: opened.plaintext,
      metadata: {
        eventId: event.id,
        outerPubkey: event.pubkey,
        ...(expiration === undefined ? {} : { expiresAt: expiration }),
      },
    };
  } catch {
    return undefined;
  }
}
