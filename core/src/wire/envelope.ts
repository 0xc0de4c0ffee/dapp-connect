/** envelope construction, opening, and outer-tag validation. */

import {
  finalizeEvent, generateSecretKey, getEventHash, nip44, verifyEvent,
  type Event,
} from 'nostr-tools';
import { createRumor } from 'nostr-tools/nip59';
import { utf8Chars, utf8Size } from '../common/util.ts';
import type { RelayLimits } from './limits.ts';
import {
  DIRECT_KIND,
  DIRECT_MAX_PAST_SECONDS,
  EPHEMERAL_GIFT_WRAP_KIND,
  MAX_EXPIRY_SECONDS,
  MAX_FUTURE_SECONDS,
  MAX_PAST_SECONDS,
  MAX_RETENTION_SECONDS,
  RUMOR_KIND,
  SEAL_KIND,
  STORED_GIFT_WRAP_KIND,
  type Envelope,
  type Retention,
} from './types.ts';
import { isHex64 } from './validation.ts';

/** Keep ephemeral wraps inside relay ephemeral-event lifetime policies. */
const EPHEMERAL_WRAP_MAX_PAST_SECONDS = 60;

type Rumor = ReturnType<typeof createRumor>;
type Seal = Event;

export interface BuildEventOptions {
  secretKey: Uint8Array;
  recipientPubkey: string;
  plaintext: string;
  envelope: Envelope;
  retention: Retention;
  now: number;
  maxPastSeconds: number;
}

export interface OpenEventOptions {
  secretKey: Uint8Array;
  envelope: Envelope;
  event: Event;
  now: number;
}

export interface OpenedEvent {
  senderPubkey: string;
  plaintext: string;
  createdAt: number;
}

function randomPastTimestamp(now: number, maxPastSeconds: number): number {
  if (maxPastSeconds <= 0) return now;
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  const fraction = buffer[0]! / 0x1_0000_0000;
  return now - Math.max(1, Math.floor(fraction * maxPastSeconds));
}

export function validTimestamp(value: unknown, now: number): value is number {
  return Number.isSafeInteger(value) &&
    (value as number) >= now - MAX_PAST_SECONDS - MAX_FUTURE_SECONDS &&
    (value as number) <= now + MAX_FUTURE_SECONDS;
}

/** Direct envelopes carry no expiration; their freshness window is tighter. */
export function validDirectTimestamp(value: unknown, now: number): value is number {
  return Number.isSafeInteger(value) &&
    (value as number) >= now - DIRECT_MAX_PAST_SECONDS &&
    (value as number) <= now + MAX_FUTURE_SECONDS;
}

export function subscriptionKind(envelope: Envelope, retention: Retention): number {
  if (envelope === 'nip44') return DIRECT_KIND;
  return retention > 0 ? STORED_GIFT_WRAP_KIND : EPHEMERAL_GIFT_WRAP_KIND;
}

export function relayEventFrameBytes(event: Event): number {
  return utf8Size(JSON.stringify(['EVENT', event]));
}

export function relayEventWithinLimits(event: Event, limits: RelayLimits): boolean {
  return relayEventFrameBytes(event) <= limits.maxMessageBytes &&
    utf8Chars(event.content) <= limits.maxContentChars;
}

export function assertRelayEventLimits(event: Event, limits: RelayLimits): void {
  if (!relayEventWithinLimits(event, limits) || event.tags.length > limits.maxEventTags) {
    throw new Error('event exceeds relay limits');
  }
}

export function buildEvent(options: BuildEventOptions): Event {
  const { secretKey, recipientPubkey, plaintext, envelope, retention, now, maxPastSeconds } = options;
  if (envelope === 'nip44') {
    const directKey = nip44.v2.utils.getConversationKey(secretKey, recipientPubkey);
    return finalizeEvent({
      kind: DIRECT_KIND,
      created_at: now,
      tags: [['p', recipientPubkey]],
      content: nip44.v2.encrypt(plaintext, directKey),
    }, secretKey);
  }

  // `nip59.createRumor` builds the unsigned rumor and canonical ID. The
  // package's `createWrap` fixes kind 1059 and a single p tag, while ERC-X
  // selects 21059 or 1059 plus an expiration.
  const rumor = createRumor({
    created_at: now,
    kind: RUMOR_KIND,
    tags: [['expiration', String(now + MAX_EXPIRY_SECONDS)]],
    content: plaintext,
  }, secretKey);
  const sealKey = nip44.v2.utils.getConversationKey(secretKey, recipientPubkey);
  const seal = finalizeEvent({
    kind: SEAL_KIND,
    created_at: randomPastTimestamp(now, maxPastSeconds),
    tags: [],
    content: nip44.v2.encrypt(JSON.stringify(rumor), sealKey),
  }, secretKey);
  const ephemeralKey = generateSecretKey();
  const wrapKey = nip44.v2.utils.getConversationKey(ephemeralKey, recipientPubkey);
  const stored = retention > 0;
  const wrapMaxPast = stored
    ? maxPastSeconds
    : Math.min(maxPastSeconds, EPHEMERAL_WRAP_MAX_PAST_SECONDS);
  return finalizeEvent({
    kind: stored ? STORED_GIFT_WRAP_KIND : EPHEMERAL_GIFT_WRAP_KIND,
    created_at: randomPastTimestamp(now, wrapMaxPast),
    tags: stored
      ? [['p', recipientPubkey], ['expiration', String(now + retention)]]
      : [['p', recipientPubkey]],
    content: nip44.v2.encrypt(JSON.stringify(seal), wrapKey),
  }, ephemeralKey);
}

/**
 * Returns the validated outer expiration, `undefined` when the mode has none,
 * or `null` when the tags are invalid.
 */
export function outerExpiration(
  event: Event,
  publicKey: string,
  envelope: Envelope,
  retention: Retention,
  now: number,
): number | undefined | null {
  let recipients = 0;
  let recipient: string | undefined;
  let expirations = 0;
  let expiration: string | undefined;
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.length !== 2 ||
        typeof tag[0] !== 'string' || typeof tag[1] !== 'string') return null;
    if (tag[0] === 'p') {
      recipients++;
      recipient = tag[1];
    } else if (tag[0] === 'expiration') {
      expirations++;
      expiration = tag[1];
    }
  }
  if (recipients !== 1 || recipient !== publicKey) return null;
  if (envelope === 'nip44' || retention <= 0) {
    return event.tags.length === 1 ? undefined : null;
  }
  if (event.tags.length !== 2 || expirations !== 1) return null;
  const value = expiration ?? '';
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const expires = Number(value);
  if (!Number.isSafeInteger(expires) || expires <= now ||
      expires > now + MAX_RETENTION_SECONDS + MAX_FUTURE_SECONDS ||
      expires <= event.created_at) return null;
  return expires;
}

function openDirect(secretKey: Uint8Array, event: Event): string {
  const key = nip44.v2.utils.getConversationKey(secretKey, event.pubkey);
  return nip44.v2.decrypt(event.content, key);
}

function openSeal(secretKey: Uint8Array, event: Event, now: number): Seal {
  const wrapperKey = nip44.v2.utils.getConversationKey(secretKey, event.pubkey);
  const seal = JSON.parse(nip44.v2.decrypt(event.content, wrapperKey)) as Seal;
  if (!seal || seal.kind !== SEAL_KIND || !Array.isArray(seal.tags) ||
      seal.tags.length !== 0 || !isHex64(seal.pubkey) ||
      typeof seal.content !== 'string' ||
      !validTimestamp(seal.created_at, now)) {
    throw new Error('seal is invalid');
  }
  if (!verifyEvent(seal)) throw new Error('seal signature is invalid');
  return seal;
}

function openRumor(secretKey: Uint8Array, seal: Seal, now: number): Rumor {
  const rumorKey = nip44.v2.utils.getConversationKey(secretKey, seal.pubkey);
  const rumor = JSON.parse(nip44.v2.decrypt(seal.content, rumorKey)) as Rumor;
  if (!rumor || Object.hasOwn(rumor, 'sig') || rumor.kind !== RUMOR_KIND ||
      rumor.pubkey !== seal.pubkey ||
      typeof rumor.content !== 'string' ||
      !validTimestamp(rumor.created_at, now) ||
      !Array.isArray(rumor.tags)) {
    throw new Error('rumor is invalid');
  }
  if (getEventHash(rumor) !== rumor.id) throw new Error('rumor ID is invalid');
  const expiration = rumor.tags[0];
  if (rumor.tags.length !== 1 || !Array.isArray(expiration) ||
      expiration.length !== 2 || expiration[0] !== 'expiration' ||
      !/^(0|[1-9][0-9]*)$/.test(expiration[1] ?? '')) {
    throw new Error('rumor expiration is invalid');
  }
  const expires = Number(expiration[1]);
  if (!Number.isSafeInteger(expires) || expires <= rumor.created_at ||
      expires > rumor.created_at + MAX_EXPIRY_SECONDS) {
    throw new Error('rumor expiration is invalid');
  }
  if (expires <= now) throw new Error('rumor is expired');
  return rumor;
}

export function openEvent(options: OpenEventOptions): OpenedEvent {
  const { secretKey, envelope, event, now } = options;
  if (envelope === 'nip44') {
    return {
      senderPubkey: event.pubkey,
      plaintext: openDirect(secretKey, event),
      createdAt: event.created_at,
    };
  }
  const seal = openSeal(secretKey, event, now);
  const rumor = openRumor(secretKey, seal, now);
  return {
    senderPubkey: seal.pubkey,
    plaintext: rumor.content,
    createdAt: rumor.created_at,
  };
}
