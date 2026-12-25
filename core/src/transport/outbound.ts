/** Outbound event sizing, signing, and publish lifecycle for Transport. */

import type { EventTemplate, VerifiedEvent } from 'nostr-tools';
import { emitDebug, type DebugHandler } from '../common/debug.ts';
import { utf8Size } from '../common/util.ts';
import type { RelayScope } from '../common/pool.ts';
import type { PreparedEvent } from './channel.ts';
import type { RelayInfoStore } from './relay-policy.ts';
import {
  assertRelayEventLimits,
  buildEvent,
  outerExpiration,
  validDirectTimestamp,
  validTimestamp,
} from '../wire/envelope.ts';
import { mergeRelayLimits } from '../wire/limits.ts';
import { normalizeRelays } from '../wire/uri.ts';
import { isHex64 } from '../wire/validation.ts';
import type { Envelope, Retention } from '../wire/types.ts';

const PREPARED_LIFETIME_SECONDS = 120;

interface PreparedState {
  event: import('nostr-tools').Event;
  relays: string[];
  epoch: number;
  deadline: number;
}

export interface OutboundHost {
  readonly scope: RelayScope;
  readonly relayInfo: RelayInfoStore;
  readonly maxJsonBytes: number;
  readonly debug: DebugHandler | undefined;
  secretKey(): Uint8Array;
  relays(): string[];
  envelope(): Envelope;
  retention(): Retention;
  epoch(): number;
  closed(): boolean;
  queueRelayInfo(relays: readonly string[]): void;
  supportsStored(relays: readonly string[]): boolean;
  signAuth(template: EventTemplate): Promise<VerifiedEvent>;
}

export class OutboundPublisher {
  readonly #host: OutboundHost;
  readonly #prepared = new WeakMap<PreparedEvent, PreparedState>();

  constructor(host: OutboundHost) {
    this.#host = host;
  }

  async canSend(recipient: string, plaintext: string, relays = this.#host.relays()): Promise<boolean> {
    const targets = normalizeRelays(relays);
    this.#host.queueRelayInfo(targets);
    await this.#host.relayInfo.ready();
    const infos = this.#host.relayInfo.infos(targets);
    const now = Math.floor(Date.now() / 1_000);
    if (!isHex64(recipient) || !plaintext ||
        utf8Size(plaintext) > this.#host.maxJsonBytes ||
        infos.some((info) =>
          info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) return false;
    const stored = this.#host.envelope() === 'nip59' && this.#host.retention() > 0;
    if (stored && !this.#host.supportsStored(targets)) return false;
    const limits = mergeRelayLimits(infos, undefined, now);
    if (limits.maxEventTags < (stored ? 2 : 1)) return false;
    try {
      const event = buildEvent({
        secretKey: this.#host.secretKey(), recipientPubkey: recipient, plaintext,
        envelope: this.#host.envelope(), retention: this.#host.retention(),
        now, maxPastSeconds: limits.maxPastSeconds,
      });
      assertRelayEventLimits(event, limits);
      return true;
    } catch {
      return false;
    }
  }

  async send(recipientPubkey: string, plaintext: string, relays = this.#host.relays()): Promise<void> {
    const targets = normalizeRelays(relays);
    this.#host.queueRelayInfo(targets);
    await this.#host.relayInfo.ready();
    const targetInfo = this.#host.relayInfo.infos(targets);
    const now = Math.floor(Date.now() / 1_000);
    if (targetInfo.some((info) =>
      info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) {
      throw new Error('relay does not accept the current timestamp');
    }
    const limits = mergeRelayLimits(targetInfo, undefined, now);
    const stored = this.#host.envelope() === 'nip59' && this.#host.retention() > 0;
    if (stored && !this.#host.supportsStored(targets)) {
      throw new Error('relay does not advertise NIP-40 retention');
    }
    const requiredTags = stored ? 2 : 1;
    if (!isHex64(recipientPubkey) || !plaintext.length ||
        utf8Size(plaintext) > this.#host.maxJsonBytes ||
        limits.maxEventTags < requiredTags) {
      throw new Error('message is invalid');
    }
    const event = buildEvent({
      secretKey: this.#host.secretKey(),
      recipientPubkey,
      plaintext,
      envelope: this.#host.envelope(),
      retention: this.#host.retention(),
      now,
      maxPastSeconds: limits.maxPastSeconds,
    });
    assertRelayEventLimits(event, limits);
    emitDebug(this.#host.debug, 'ercx.transport', 'publish_started', {
      relays: targets.length, bytes: utf8Size(plaintext),
    });
    await Promise.any(this.#host.scope.pool.publish(targets, event, {
      onauth: async (template) => this.#host.signAuth(template),
    }));
    emitDebug(this.#host.debug, 'ercx.transport', 'publish_succeeded', { relays: targets.length });
  }

  async prepareEvent(
    recipient: string,
    plaintext: string,
    relays = this.#host.relays(),
  ): Promise<PreparedEvent> {
    if (this.#host.closed()) throw new Error('transport is closed');
    const epoch = this.#host.epoch();
    const targets = normalizeRelays(relays);
    this.#host.queueRelayInfo(targets);
    await this.#host.relayInfo.ready();
    if (this.#host.closed() || epoch !== this.#host.epoch()) {
      throw new Error('transport changed during preparation');
    }
    const now = Math.floor(Date.now() / 1_000);
    const infos = this.#host.relayInfo.infos(targets);
    if (infos.some((info) =>
      info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) {
      throw new Error('relay does not accept the current timestamp');
    }
    const stored = this.#host.envelope() === 'nip59' && this.#host.retention() > 0;
    if (stored && !this.#host.supportsStored(targets)) {
      throw new Error('relay does not advertise NIP-40 retention');
    }
    const limits = mergeRelayLimits(infos, undefined, now);
    if (!isHex64(recipient) || !plaintext ||
        utf8Size(plaintext) > this.#host.maxJsonBytes ||
        limits.maxEventTags < (stored ? 2 : 1)) throw new Error('message is invalid');
    const event = buildEvent({
      secretKey: this.#host.secretKey(), recipientPubkey: recipient, plaintext,
      envelope: this.#host.envelope(), retention: this.#host.retention(),
      now, maxPastSeconds: limits.maxPastSeconds,
    });
    assertRelayEventLimits(event, limits);
    const deadline = Math.min(now + PREPARED_LIFETIME_SECONDS,
      this.#host.envelope() === 'nip59'
        ? now + (stored ? this.#host.retention() : 600)
        : now + 600);
    const prepared = Object.freeze({ id: event.id });
    this.#prepared.set(prepared, { event, relays: targets, epoch, deadline });
    return prepared;
  }

  async publishPrepared(prepared: PreparedEvent): Promise<void> {
    const state = this.#prepared.get(prepared);
    if (!state || this.#host.closed() || state.epoch !== this.#host.epoch() ||
        Math.floor(Date.now() / 1_000) >= state.deadline) {
      throw new Error('prepared event is stale');
    }
    this.#host.queueRelayInfo(state.relays);
    await this.#host.relayInfo.ready();
    const now = Math.floor(Date.now() / 1_000);
    if (this.#host.closed() || state.epoch !== this.#host.epoch() || now >= state.deadline) {
      throw new Error('prepared event is stale');
    }
    const infos = this.#host.relayInfo.infos(state.relays);
    // Signed timestamp and stored NIP-40 deadline cannot be refreshed without
    // changing the ID; refuse rather than publishing an expired event.
    if (this.#host.envelope() === 'nip44' &&
        !validDirectTimestamp(state.event.created_at, now) ||
        this.#host.envelope() === 'nip59' &&
        (!validTimestamp(state.event.created_at, now) ||
         this.#host.retention() > 0 &&
         outerExpiration(state.event, state.event.tags[0]?.[1] ?? '',
           this.#host.envelope(), this.#host.retention(), now) === null)) {
      throw new Error('prepared event is stale');
    }
    if (this.#host.envelope() === 'nip59' && this.#host.retention() > 0 &&
        !this.#host.supportsStored(state.relays)) {
      throw new Error('relay does not advertise NIP-40 retention');
    }
    if (infos.some((info) =>
      info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) {
      throw new Error('relay does not accept the current timestamp');
    }
    assertRelayEventLimits(state.event, mergeRelayLimits(infos, undefined, now));
    this.#prepared.delete(prepared);
    await Promise.any(this.#host.scope.pool.publish(state.relays, state.event, {
      onauth: async (template) => this.#host.signAuth(template),
    }));
  }
}
