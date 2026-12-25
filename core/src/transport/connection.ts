import {
  finalizeEvent, generateSecretKey, getPublicKey, type Event,
} from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import { emitDebug, type DebugHandler } from '../common/debug.ts';
import type { NostrAuthSigner } from '../common/contracts.ts';
import { randomId, relayPublishError } from '../common/util.ts';
import type { Channel, PreparedEvent, ReceiveMetadata, StoredQueryResult } from './channel.ts';
import { RelayPool, RelayScope } from '../common/pool.ts';
import { subscribeRelays } from '../common/relay-subscription.ts';
import { openIncomingEvent } from './receive.ts';
import { OutboundPublisher } from './outbound.ts';
import {
  MAX_RETENTION_SECONDS,
  STORED_REPLAY_LIMIT,
  type Envelope,
  type Retention,
} from '../wire/types.ts';
import { isHex64, validateEnvelope } from '../wire/validation.ts';
import { subscriptionKind } from '../wire/envelope.ts';
import { normalizeRelays } from '../wire/uri.ts';
import { mergeRelayLimits, type RelayLimits } from '../wire/limits.ts';
import { RelayInfoStore, type RelayInfoConfig } from './relay-policy.ts';

export type { RelayInfoConfig } from './relay-policy.ts';

const MAX_JSON_BYTES = 65_536;

export interface TransportOptions {
  relays: string[];
  secretKey?: Uint8Array;
  pool?: SimplePool | RelayPool;
  maxJsonBytes?: number;
  /** Fetch NIP-11 documents and apply the strictest advertised limits. */
  relayInfo?: boolean | RelayInfoConfig;
  /** Envelope selected by the session. Default `nip59`; `nip44` is direct. */
  envelope?: Envelope;
  /** Stored-wrapper seconds; `0` is ephemeral/direct. */
  retention?: Retention;
  /** Sign NIP-42 challenges with an application-owned key instead of the transport key. */
  authSigner?: NostrAuthSigner;
  debug?: DebugHandler;
}


export class Transport implements Channel {
  secretKey: Uint8Array;
  publicKey: string;
  relays: string[];
  maxJsonBytes: number;
  readonly #scope: RelayScope;
  readonly #pendingReady = new Set<Promise<void>>();
  readonly #debug: DebugHandler | undefined;
  readonly #authSigner: NostrAuthSigner | undefined;
  readonly #relayInfo: RelayInfoStore;
  #envelope: Envelope;
  #retention: Retention;
  readonly #subscriptionRelays = new Map<() => void, readonly string[]>();
  readonly #subscriptions = new Set<() => void>();
  readonly #failedSubscriptions = new Map<() => void, string>();
  readonly #admitted = new Map<() => void, Set<string>>();
  #latestSubscription: (() => void) | undefined;
  #epoch = 0;
  #closed = false;
  readonly #outbound: OutboundPublisher;

  constructor(options: TransportOptions) {
    this.secretKey = options.secretKey ?? generateSecretKey();
    this.publicKey = getPublicKey(this.secretKey);
    this.relays = normalizeRelays(options.relays);
    this.maxJsonBytes = options.maxJsonBytes ?? MAX_JSON_BYTES;
    this.#debug = options.debug;
    this.#authSigner = options.authSigner;
    const relayInfoConfig = typeof options.relayInfo === 'object' && options.relayInfo
      ? options.relayInfo
      : {};
    const applied = validateEnvelope(options.envelope ?? 'nip59', options.retention ?? 0);
    this.#envelope = applied.envelope;
    this.#retention = applied.retention;
    if (this.maxJsonBytes < 1 || !Number.isSafeInteger(this.maxJsonBytes)) {
      throw new Error('transport configuration is invalid');
    }
    // An application auth signer is a distinct NIP-42 identity that cannot be
    // derived from the transport key, so give each such connection its own pool.
    const authKey = this.#authSigner ? `auth-signer:${randomId()}` : this.publicKey;
    this.#scope = new RelayScope(authKey, options.pool);
    this.#scope.retain(this.relays);
    this.#relayInfo = new RelayInfoStore(
      () => Boolean(options.relayInfo) || (this.#envelope === 'nip59' && this.#retention > 0),
      relayInfoConfig,
      () => [this.relays, ...this.#subscriptionRelays.values()],
    );
    this.#outbound = new OutboundPublisher({
      scope: this.#scope,
      relayInfo: this.#relayInfo,
      maxJsonBytes: this.maxJsonBytes,
      debug: this.#debug,
      secretKey: () => this.secretKey,
      relays: () => this.relays,
      envelope: () => this.#envelope,
      retention: () => this.#retention,
      epoch: () => this.#epoch,
      closed: () => this.#closed,
      queueRelayInfo: (relays) => this.#queueRelayInfo(relays),
      supportsStored: (relays) => this.#supportsStored(relays),
      signAuth: (template) => this.#signAuth(template),
    });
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

  #queueRelayInfo(relays: readonly string[]): void {
    if (!this.#relayInfo.enabled &&
        !(this.#envelope === 'nip59' && this.#retention > 0)) return;
    this.#relayInfo.queue(relays);
  }

  relayPolicy(): { authRequired: boolean; restrictedWrites: boolean; paymentRequired: boolean } {
    return this.#relayInfo.policy(this.relays);
  }

  /** Every target relay must advertise NIP-40 before stored mode is usable. */
  #supportsStored(relays: readonly string[]): boolean {
    return this.#relayInfo.supportsStored(relays);
  }

  async ready(): Promise<void> {
    this.#queueRelayInfo(this.relays);
    await this.#relayInfo.ready();
    if (this.#envelope === 'nip59' && this.#retention > 0 &&
        !this.#supportsStored(this.relays)) {
      throw new Error('relay does not advertise NIP-40 retention');
    }
    await Promise.all([...this.#pendingReady]);
    const failure = this.#failedSubscriptions.values().next().value;
    if (failure !== undefined) {
      throw new Error(`subscription closed before readiness: ${failure}`);
    }
  }

  setEnvelope(envelope: Envelope, retention = 0): void {
    const applied = validateEnvelope(envelope, retention);
    if (this.#envelope !== applied.envelope || this.#retention !== applied.retention) this.#epoch++;
    this.#envelope = applied.envelope;
    this.#retention = applied.retention;
  }

  createRotation(): { publicKey: string; apply(): void } {
    const secretKey = generateSecretKey();
    const publicKey = getPublicKey(secretKey);
    return {
      publicKey,
      apply: () => {
        if (!this.#authSigner) this.#scope.setAuthKey(publicKey);
        this.#epoch++;
        this.secretKey = secretKey;
        this.publicKey = publicKey;
      },
    };
  }

  setRelays(relays: string[]): void {
    const next = normalizeRelays(relays);
    const changed = next.length !== this.relays.length ||
      next.some((relay, index) => relay !== this.relays[index]);
    this.#scope.retain(next);
    this.relays = next;
    if (changed) {
      this.#epoch++;
      this.#relayInfo.relaysChanged();
    }
    this.#queueRelayInfo(next);
    this.#scope.release(this.#scope.retained().filter((relay) => !next.includes(relay)));
  }

  canSend(recipient: string, plaintext: string, relays = this.relays): Promise<boolean> {
    return this.#outbound.canSend(recipient, plaintext, relays);
  }

  send(recipientPubkey: string, plaintext: string, relays = this.relays): Promise<void> {
    return this.#outbound.send(recipientPubkey, plaintext, relays);
  }

  prepareEvent(recipient: string, plaintext: string, relays = this.relays): Promise<PreparedEvent> {
    return this.#outbound.prepareEvent(recipient, plaintext, relays);
  }

  publishPrepared(prepared: PreparedEvent): Promise<void> {
    return this.#outbound.publishPrepared(prepared);
  }

  admittedRelays(relays: readonly string[]): string[] {
    const cleanup = this.#latestSubscription;
    const admitted = cleanup ? this.#admitted.get(cleanup) : undefined;
    if (!admitted) return [];
    return relays.filter((relay) => admitted.has(relay));
  }

  subscribe(handler: (senderPubkey: string, plaintext: string) => void): () => void {
    return this.#subscribeOn(this.relays, handler);
  }

  /**
   * Bounded stored-event lookup by ID. Only NIP-59 stored sessions can use
   * this; ephemeral/direct sessions return no results.
   */
  async queryStored(
    relays: string[],
    ids: readonly string[],
    timeoutMs = 5_000,
  ): Promise<StoredQueryResult[]> {
    const unique = [...new Set(ids)];
    if (!unique.length || this.#envelope !== 'nip59' || this.#retention <= 0) return [];
    const targets = normalizeRelays(relays);
    this.#queueRelayInfo(targets);
    await this.#relayInfo.ready();
    if (!this.#supportsStored(targets)) return [];
    const lease = this.#scope.lease(targets);
    const kind = subscriptionKind(this.#envelope, this.#retention);
    const now = Math.floor(Date.now() / 1_000);
    const limits = mergeRelayLimits(this.#relayInfo.infos(targets), undefined, now);
    const secretKey = this.secretKey;
    const publicKey = this.publicKey;
    const envelope = this.#envelope;
    const retention = this.#retention;
    return await new Promise<StoredQueryResult[]>((resolve, reject) => {
      const results: StoredQueryResult[] = [];
      const seen = new Set<string>();
      const requested = new Set(unique);
      let settled = false;
      let subscription: { close(): void } | undefined;
      const settledRelays = new Set<string>();
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { subscription?.close(); } catch { /* best-effort */ }
        lease.release();
        if (error) reject(error); else resolve(results);
      };
      const noteRelay = (url: string) => {
        settledRelays.add(url);
        if (settledRelays.size >= targets.length) queueMicrotask(() => finish());
      };
      const timer = setTimeout(() => finish(), Math.max(1, timeoutMs));
      try {
        subscription = subscribeRelays(lease.pool, targets, {
          ids: unique,
          kinds: [kind],
          '#p': [publicKey],
          limit: unique.length,
        }, {
          onauth: async (template: Parameters<typeof finalizeEvent>[0]) =>
            this.#signAuth(template),
          oneose: ({ url }) => noteRelay(url),
          onclose: ({ url }) => noteRelay(url),
          onevent: (event: Event) => {
            if (settled || seen.has(event.id) || !requested.has(event.id)) return;
            const current = Math.floor(Date.now() / 1_000);
            const opened = openIncomingEvent({
              secretKey, publicKey, event, envelope, retention, kind,
              now: current, limits, maxJsonBytes: this.maxJsonBytes,
            });
            if (!opened) return;
            seen.add(event.id);
            results.push(opened);
          },
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error('stored query failed'));
      }
    });
  }

  subscribeWithMetadata(
    handler: (sender: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    return this.#subscribeOn(this.relays, handler);
  }

  subscribeOnWithMetadata(
    relays: string[],
    handler: (sender: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    return this.#subscribeOn(normalizeRelays(relays), handler);
  }

  subscribeOn(
    relays: string[],
    handler: (senderPubkey: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    return this.#subscribeOn(normalizeRelays(relays), handler);
  }

  #subscribeOn(
    relays: string[],
    handler: (senderPubkey: string, plaintext: string, metadata: ReceiveMetadata) => void,
  ): () => void {
    this.#queueRelayInfo(relays);
    const infoReady = this.#relayInfo.ready();
    const lease = this.#scope.lease(relays);
    const secretKey = this.secretKey;
    const publicKey = this.publicKey;
    const envelope = this.#envelope;
    const retention = this.#retention;
    const seen = new Set<string>();
    let receiveLimits: RelayLimits | undefined;
    const onauth = async (template: Parameters<typeof finalizeEvent>[0]) =>
      this.#signAuth(template, secretKey);
    let settle!: () => void;
    let fail!: (error: Error) => void;
    let settled = false;
    let active = true;
    let subscription: { close(reason?: string): void } | undefined;
    const eosed = new Set<string>();
    const failed = new Map<string, string>();
    const ready = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
    void ready.catch(() => undefined);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      this.#pendingReady.delete(ready);
      if (error) fail(error);
      else settle();
    };
    const failWith = (reason: string) => {
      this.#failedSubscriptions.set(cleanup, reason);
      finish(new Error(`subscription closed before readiness: ${reason}`));
    };
    const failureSummary = () => {
      const reasons = [...new Set(failed.values())].filter(Boolean);
      return reasons.length ? reasons.join('; ') : 'subscription closed';
    };
    const markFailed = (relay: string, reason: string) => {
      eosed.delete(relay);
      failed.set(relay, reason || 'subscription closed');
    };
    let readinessCheck = false;
    const evaluate = () => {
      if (settled || !active) return;
      if (!relays.every((relay) => eosed.has(relay) || failed.has(relay))) return;
      if (eosed.size === 0) {
        failWith(failureSummary());
        return;
      }
      if (readinessCheck) return;
      readinessCheck = true;
      const admitted = relays.filter((relay) => eosed.has(relay));
      void infoReady.then(() => queueMicrotask(() => {
        if (!active || settled) return;
        if (stored && !this.#supportsStored(admitted)) {
          failWith('relay does not advertise NIP-40 retention');
        } else {
          finish();
        }
      }));
    };
    const cleanup = () => {
      this.#subscriptions.delete(cleanup);
      this.#subscriptionRelays.delete(cleanup);
      this.#admitted.delete(cleanup);
      if (this.#latestSubscription === cleanup) this.#latestSubscription = undefined;
      active = false;
      if (!settled) finish(new Error('subscription closed before readiness'));
      this.#failedSubscriptions.delete(cleanup);
      try { subscription?.close(); } catch { /* best-effort */ }
      lease.release();
    };
    this.#pendingReady.add(ready);
    this.#subscriptions.add(cleanup);
    this.#subscriptionRelays.set(cleanup, relays);
    this.#admitted.set(cleanup, eosed);
    this.#latestSubscription = cleanup;
    const kind = subscriptionKind(envelope, retention);
    const stored = envelope === 'nip59' && retention > 0;
    const filter = {
      kinds: [kind], '#p': [publicKey],
      limit: stored ? STORED_REPLAY_LIMIT : 0,
    };
    try {
      subscription = subscribeRelays(lease.pool, relays, filter, {
        onauth,
        oneose: ({ url, hints }) => {
          if (!active) return;
          if (hints.includes('auth')) {
            markFailed(url, 'auth-required: NIP-67 auth hint');
            evaluate();
            return;
          }
          failed.delete(url);
          eosed.add(url);
          evaluate();
        },
        onclose: ({ url, reason }) => {
          if (!active) return;
          const target = url && relays.includes(url)
            ? url
            : relays.find((relay) => !eosed.has(relay) && !failed.has(relay)) ?? relays[0]!;
          markFailed(target, reason);
          if (settled) {
            if (eosed.size === 0) failWith(reason || 'subscription closed');
            return;
          }
          evaluate();
        },
        onevent: (event: Event) => {
          const process = () => {
            if (!active || seen.has(event.id)) return;
            const now = Math.floor(Date.now() / 1_000);
            receiveLimits ??= mergeRelayLimits(this.#relayInfo.infos(relays));
            const opened = openIncomingEvent({
              secretKey, publicKey, event, envelope, retention, kind,
              now, limits: receiveLimits, maxJsonBytes: this.maxJsonBytes,
            });
            if (!opened) return;
            seen.add(event.id);
            if (seen.size > 1_024) seen.delete(seen.values().next().value!);
            handler(opened.sender, opened.plaintext, opened.metadata);
          };
          if (this.#relayInfo.enabled || stored) void this.#relayInfo.ready().then(process);
          else process();
        },
      });
    } catch (error) {
      cleanup();
      throw error;
    }
    if (!active) {
      try { subscription.close(); } catch { /* best-effort */ }
    }
    return cleanup;
  }

  close(): void {
    this.#closed = true;
    this.#epoch++;
    for (const cleanup of [...this.#subscriptions]) cleanup();
    this.#scope.close();
    emitDebug(this.#debug, 'ercx.transport', 'closed', undefined, 'info');
  }
}
