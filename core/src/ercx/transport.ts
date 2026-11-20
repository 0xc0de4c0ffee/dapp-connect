import {
  finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event,
} from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import { emitDebug, type DebugHandler } from '../common/debug.ts';
import type { NostrAuthSigner } from '../common/contracts.ts';
import { randomId, utf8Size } from '../common/util.ts';
import type { ErcXChannel } from './channel.ts';
import { RelayPool } from '../common/pool.ts';
import { RelayScope } from '../common/relay-scope.ts';
import {
  ERC_X_MAX_RETENTION_SECONDS,
  ERC_X_STORED_REPLAY_LIMIT,
  type ErcXEnvelope,
  type ErcXRetention,
} from './types.ts';
import { isErcXHex64 } from './validation.ts';
import {
  assertRelayEventLimits,
  buildErcXEvent,
  openErcXEvent,
  outerExpiration,
  relayEventWithinLimits,
  subscriptionKind,
  validDirectTimestamp,
  validTimestamp,
} from './envelope.ts';
import { normalizeErcXRelays } from './uri.ts';
import {
  fetchErcXRelayInfo,
  mergeErcXRelayLimits,
  type ErcXRelayInfo,
  type ErcXRelayLimits,
} from './relay-info.ts';

const MAX_JSON_BYTES = 65_536;

export interface ErcXRelayInfoConfig {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface ErcXTransportOptions {
  relays: string[];
  secretKey?: Uint8Array;
  pool?: SimplePool | RelayPool;
  maxJsonBytes?: number;
  /** Fetch NIP-11 documents and apply the strictest advertised limits. */
  relayInfo?: boolean | ErcXRelayInfoConfig;
  /** Envelope selected by the session. Default `nip59`; `nip44` is direct. */
  envelope?: ErcXEnvelope;
  /** Stored-wrapper seconds; `0` is ephemeral/direct. */
  retention?: ErcXRetention;
  /** Sign NIP-42 challenges with an application-owned key instead of the transport key. */
  authSigner?: NostrAuthSigner;
  debug?: DebugHandler;
}


export class ErcXTransport implements ErcXChannel {
  secretKey: Uint8Array;
  publicKey: string;
  relays: string[];
  maxJsonBytes: number;
  readonly #scope: RelayScope;
  readonly #pendingReady = new Set<Promise<void>>();
  readonly #debug: DebugHandler | undefined;
  readonly #authSigner: NostrAuthSigner | undefined;
  readonly #relayInfoEnabled: boolean;
  readonly #relayInfoConfig: ErcXRelayInfoConfig;
  #envelope: ErcXEnvelope;
  #retention: ErcXRetention;
  #authRequired = false;
  #restrictedWrites = false;
  #paymentRequired = false;
  readonly #relayInfo = new Map<string, ErcXRelayInfo>();
  readonly #relayInfoPending = new Set<string>();
  readonly #subscriptions = new Set<() => void>();
  readonly #failedSubscriptions = new Set<() => void>();
  #infoReady: Promise<void> = Promise.resolve();

  constructor(options: ErcXTransportOptions) {
    this.secretKey = options.secretKey ?? generateSecretKey();
    this.publicKey = getPublicKey(this.secretKey);
    this.relays = normalizeErcXRelays(options.relays);
    this.maxJsonBytes = options.maxJsonBytes ?? MAX_JSON_BYTES;
    this.#debug = options.debug;
    this.#authSigner = options.authSigner;
    this.#relayInfoEnabled = Boolean(options.relayInfo);
    this.#relayInfoConfig = typeof options.relayInfo === 'object' && options.relayInfo
      ? options.relayInfo
      : {};
    this.#envelope = options.envelope ?? 'nip59';
    if (this.#envelope !== 'nip59' && this.#envelope !== 'nip44') {
      throw new Error('ERC-X envelope is invalid');
    }
    this.#retention = options.retention ?? 0;
    if (!Number.isSafeInteger(this.#retention) || this.#retention < 0 ||
        this.#retention > ERC_X_MAX_RETENTION_SECONDS) {
      throw new Error('ERC-X retention is invalid');
    }
    if (this.#envelope === 'nip44' && this.#retention !== 0) {
      throw new Error('ERC-X direct mode requires retention=0');
    }
    if (this.maxJsonBytes < 1 || !Number.isSafeInteger(this.maxJsonBytes)) {
      throw new Error('ERC-X transport configuration is invalid');
    }
    // An application auth signer is a distinct NIP-42 identity that cannot be
    // derived from the transport key, so give each such connection its own pool.
    const authKey = this.#authSigner ? `auth-signer:${randomId()}` : this.publicKey;
    this.#scope = new RelayScope(authKey, options.pool);
    this.#scope.retain(this.relays);
    this.#queueRelayInfo(this.relays);
  }

  async #signAuth(
    template: Parameters<typeof finalizeEvent>[0],
    secretKey = this.secretKey,
  ) {
    return this.#authSigner
      ? this.#authSigner(template)
      : finalizeEvent(template, secretKey);
  }

  async #loadRelayInfo(relays: readonly string[]): Promise<void> {
    const results = await Promise.allSettled(relays.map(async (relay) => ({
      relay,
      info: await fetchErcXRelayInfo(relay, this.#relayInfoConfig),
    })));
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      this.#relayInfo.set(result.value.relay, result.value.info);
    }
    this.#updateRelayPolicy();
  }

  #updateRelayPolicy(): void {
    const infos = this.relays.flatMap((relay) => {
      const info = this.#relayInfo.get(relay);
      return info ? [info] : [];
    });
    this.#authRequired = infos.some((info) => info.auth_required === true);
    this.#restrictedWrites = infos.some((info) => info.restricted_writes === true);
    this.#paymentRequired = infos.some((info) => info.payment_required === true);
  }

  #queueRelayInfo(relays: readonly string[]): void {
    if (!this.#relayInfoEnabled) return;
    const pending = relays.filter((relay) =>
      !this.#relayInfo.has(relay) && !this.#relayInfoPending.has(relay));
    if (!pending.length) return;
    for (const relay of pending) this.#relayInfoPending.add(relay);
    this.#infoReady = this.#infoReady
      .then(() => this.#loadRelayInfo(pending))
      .finally(() => pending.forEach((relay) => this.#relayInfoPending.delete(relay)));
  }

  relayPolicy(): { authRequired: boolean; restrictedWrites: boolean; paymentRequired: boolean } {
    return {
      authRequired: this.#authRequired,
      restrictedWrites: this.#restrictedWrites,
      paymentRequired: this.#paymentRequired,
    };
  }

  async ready(): Promise<void> {
    await this.#infoReady;
    await Promise.all([...this.#pendingReady]);
    if (this.#failedSubscriptions.size) {
      throw new Error('ERC-X subscription closed before readiness');
    }
  }

  setEnvelope(envelope: ErcXEnvelope, retention = 0): void {
    if (envelope !== 'nip59' && envelope !== 'nip44') {
      throw new Error('ERC-X envelope is invalid');
    }
    if (!Number.isSafeInteger(retention) || retention < 0 ||
        retention > ERC_X_MAX_RETENTION_SECONDS) {
      throw new Error('ERC-X retention is invalid');
    }
    if (envelope === 'nip44' && retention !== 0) {
      throw new Error('ERC-X direct mode requires retention=0');
    }
    this.#retention = retention;
    this.#envelope = envelope;
  }

  createRotation(): { publicKey: string; apply(): void } {
    const secretKey = generateSecretKey();
    const publicKey = getPublicKey(secretKey);
    return {
      publicKey,
      apply: () => {
        this.secretKey = secretKey;
        this.publicKey = publicKey;
        if (!this.#authSigner) this.#scope.setAuthKey(publicKey);
      },
    };
  }

  setRelays(relays: string[]): void {
    const next = normalizeErcXRelays(relays);
    this.#scope.retain(next);
    this.relays = next;
    this.#updateRelayPolicy();
    this.#queueRelayInfo(next);
    this.#scope.release(this.#scope.retained().filter((relay) => !next.includes(relay)));
  }

  async canSend(recipient: string, plaintext: string, relays = this.relays): Promise<boolean> {
    const targets = normalizeErcXRelays(relays);
    this.#queueRelayInfo(targets);
    await this.#infoReady;
    const infos = targets.flatMap((relay) => {
      const info = this.#relayInfo.get(relay);
      return info ? [info] : [];
    });
    const now = Math.floor(Date.now() / 1_000);
    if (!isErcXHex64(recipient) || !plaintext ||
        utf8Size(plaintext) > this.maxJsonBytes ||
        infos.some((info) =>
          info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) return false;
    const stored = this.#envelope === 'nip59' && this.#retention > 0;
    if (stored && infos.some((info) =>
      info.supported_nips !== undefined && !info.supported_nips.includes(40))) return false;
    const limits = mergeErcXRelayLimits(infos, undefined, now);
    if (limits.maxEventTags < (stored ? 2 : 1)) return false;
    try {
      const event = buildErcXEvent({
        secretKey: this.secretKey, recipientPubkey: recipient, plaintext,
        envelope: this.#envelope, retention: this.#retention,
        now, maxPastSeconds: limits.maxPastSeconds,
      });
      assertRelayEventLimits(event, limits);
      return true;
    } catch {
      return false;
    }
  }

  async send(recipientPubkey: string, plaintext: string, relays = this.relays): Promise<void> {
    const targets = normalizeErcXRelays(relays);
    this.#queueRelayInfo(targets);
    await this.#infoReady;
    const targetInfo = targets.flatMap((relay) => {
      const info = this.#relayInfo.get(relay);
      return info ? [info] : [];
    });
    const now = Math.floor(Date.now() / 1000);
    if (targetInfo.some((info) =>
      info.created_at_lower_limit !== undefined && info.created_at_lower_limit > now)) {
      throw new Error('ERC-X relay does not accept the current timestamp');
    }
    const limits = mergeErcXRelayLimits(targetInfo, undefined, now);
    const stored = this.#envelope === 'nip59' && this.#retention > 0;
    // Only fail closed when a relay explicitly advertises its NIP list.
    if (stored && targetInfo.some((info) =>
      info.supported_nips !== undefined && !info.supported_nips.includes(40))) {
      throw new Error('ERC-X relay does not advertise NIP-40 retention');
    }
    const requiredTags = stored ? 2 : 1;
    if (!isErcXHex64(recipientPubkey) || !plaintext.length ||
        utf8Size(plaintext) > this.maxJsonBytes ||
        limits.maxEventTags < requiredTags) {
      throw new Error('ERC-X message is invalid');
    }
    const onauth = async (template: Parameters<typeof finalizeEvent>[0]) =>
      this.#signAuth(template);
    const event = buildErcXEvent({
      secretKey: this.secretKey,
      recipientPubkey,
      plaintext,
      envelope: this.#envelope,
      retention: this.#retention,
      now,
      maxPastSeconds: limits.maxPastSeconds,
    });
    assertRelayEventLimits(event, limits);
    emitDebug(this.#debug, 'ercx.transport', 'publish_started', {
      relays: targets.length, bytes: utf8Size(plaintext),
    });
    await Promise.any(this.#scope.pool.publish(targets, event, { onauth }));
    emitDebug(this.#debug, 'ercx.transport', 'publish_succeeded', { relays: targets.length });
  }

  subscribe(handler: (senderPubkey: string, plaintext: string) => void): () => void {
    return this.#subscribeOn(this.relays, handler);
  }

  subscribeOn(
    relays: string[],
    handler: (senderPubkey: string, plaintext: string) => void,
  ): () => void {
    return this.#subscribeOn(normalizeErcXRelays(relays), handler);
  }

  #subscribeOn(
    relays: string[],
    handler: (senderPubkey: string, plaintext: string) => void,
  ): () => void {
    this.#queueRelayInfo(relays);
    const lease = this.#scope.lease(relays);
    const secretKey = this.secretKey;
    const publicKey = this.publicKey;
    const envelope = this.#envelope;
    const retention = this.#retention;
    const seen = new Set<string>();
    let receiveLimits: ErcXRelayLimits | undefined;
    const onauth = async (template: Parameters<typeof finalizeEvent>[0]) =>
      this.#signAuth(template, secretKey);
    let settle!: () => void;
    let fail!: (error: Error) => void;
    let settled = false;
    let active = true;
    let closed: unknown[] | undefined;
    const ready = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
    void ready.catch(() => undefined);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      this.#pendingReady.delete(ready);
      if (error) {
        this.#failedSubscriptions.add(cleanup);
        fail(error);
      } else settle();
    };
    const cleanup = () => {
      this.#subscriptions.delete(cleanup);
      active = false;
      if (!settled) finish(new Error('ERC-X subscription closed'));
      this.#failedSubscriptions.delete(cleanup);
      subscription.close();
      lease.release();
    };
    this.#pendingReady.add(ready);
    this.#subscriptions.add(cleanup);
    const kind = subscriptionKind(envelope, retention);
    const stored = envelope === 'nip59' && retention > 0;
    const filter = {
      kinds: [kind], '#p': [publicKey],
      limit: stored ? ERC_X_STORED_REPLAY_LIMIT : 0,
    };
    const subscription = lease.pool.subscribeMany(relays, filter, {
      onauth,
      oneose: () => {
        queueMicrotask(() => {
          if (closed) finish(new Error('ERC-X subscription closed before readiness'));
          else finish();
        });
      },
      onclose: (closes: unknown[]) => {
        closed = Array.isArray(closes) ? closes : [];
        if (!settled) queueMicrotask(() => {
          if (closed) finish(new Error('ERC-X subscription closed before readiness'));
        });
      },
      onevent: (event: Event) => {
        const process = () => {
          if (!active) return;
          const now = Math.floor(Date.now() / 1000);
          receiveLimits ??= mergeErcXRelayLimits(relays.flatMap((relay) => {
            const info = this.#relayInfo.get(relay);
            return info ? [info] : [];
          }));
          const limits = receiveLimits;
          const fresh = envelope === 'nip44'
            ? validDirectTimestamp(event.created_at, now)
            : validTimestamp(event.created_at, now);
          if (seen.has(event.id) || !verifyEvent(event) || event.kind !== kind ||
              !fresh ||
              !relayEventWithinLimits(event, limits) ||
              event.tags.length > limits.maxEventTags) return;
          const expiration = outerExpiration(
            event, publicKey, envelope, retention, now,
          );
          if (expiration === null) return;
          seen.add(event.id);
          if (seen.size > 1_024) seen.delete(seen.values().next().value!);
          try {
            const opened = openErcXEvent({
              secretKey,
              envelope,
              event,
              now,
            });
            if (expiration !== undefined &&
                (expiration <= opened.createdAt ||
                 expiration > opened.createdAt + retention)) return;
            if (utf8Size(opened.plaintext) <= this.maxJsonBytes) {
              handler(opened.senderPubkey, opened.plaintext);
            }
          } catch { /* Invalid direct events, wraps, seals, and rumors are ignored. */ }
        };
        if (this.#relayInfoEnabled) void this.#infoReady.then(process);
        else process();
      },
    });
    return cleanup;
  }

  close(): void {
    for (const cleanup of [...this.#subscriptions]) cleanup();
    this.#scope.close();
    emitDebug(this.#debug, 'ercx.transport', 'closed', undefined, 'info');
  }
}
