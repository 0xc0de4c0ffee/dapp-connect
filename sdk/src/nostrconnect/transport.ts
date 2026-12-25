import { finalizeEvent, generateSecretKey, getPublicKey, nip44, verifyEvent, type Event } from 'nostr-tools';
import { NostrConnect as NOSTR_CONNECT } from 'nostr-tools/kinds';
import { SimplePool } from 'nostr-tools/pool';
import { emitDebug, type DebugHandler } from 'dapp-connect/shared';
import {
  HEX_32, type ConnectionChannel, type NostrAuthSigner,
} from 'dapp-connect/shared';
import { randomId, relayPublishError, utf8Chars, utf8Size } from 'dapp-connect/shared';
import { isExpiredEvent, relayList } from './protocol.ts';
import { RelayPool } from 'dapp-connect/pool';
import { RelayScope } from 'dapp-connect/pool';
import { fetchRelayInfo } from 'dapp-connect/relay-info';

const DEFAULT_MAX_JSON_BYTES = 1_048_576;
const RELAY_COOLDOWN_MS = 30_000;

interface Nip46RelayLimits {
  maxMessageBytes: number;
  maxContentChars: number;
  maxEventTags: number;
}

/** Unadvertised relays impose no client-side limit. */
const NIP46_DEFAULT_LIMITS: Nip46RelayLimits = Object.freeze({
  maxMessageBytes: Number.MAX_SAFE_INTEGER,
  maxContentChars: Number.MAX_SAFE_INTEGER,
  maxEventTags: Number.MAX_SAFE_INTEGER,
});

async function fetchNip46RelayLimits(
  relay: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<Nip46RelayLimits> {
  const info = await fetchRelayInfo(relay, options);
  return {
    maxMessageBytes: info.max_message_length ?? NIP46_DEFAULT_LIMITS.maxMessageBytes,
    maxContentChars: info.max_content_length ?? NIP46_DEFAULT_LIMITS.maxContentChars,
    maxEventTags: info.max_event_tags ?? NIP46_DEFAULT_LIMITS.maxEventTags,
  };
}

function mergeNip46RelayLimits(infos: readonly Nip46RelayLimits[]): Nip46RelayLimits {
  const limits = { ...NIP46_DEFAULT_LIMITS };
  for (const info of infos) {
    limits.maxMessageBytes = Math.min(limits.maxMessageBytes, info.maxMessageBytes);
    limits.maxContentChars = Math.min(limits.maxContentChars, info.maxContentChars);
    limits.maxEventTags = Math.min(limits.maxEventTags, info.maxEventTags);
  }
  return limits;
}
const MAX_RELAY_DIAGNOSTICS = 8;

export interface RelayDiagnostic {
  relay: string;
  publishes: number;
  failures: number;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  lastError?: string;
}

export interface NostrConnectionOptions {
  relays: string[];
  secretKey?: Uint8Array;
  /** Share a pool across connections; defaults to the process-wide pool. */
  pool?: SimplePool | RelayPool;
  maxJsonBytes?: number;
  /** Sign NIP-42 challenges with an application-owned key instead of the transport key. */
  authSigner?: NostrAuthSigner;
  /** Fetch NIP-11 limits and reject oversized publishes before they are dropped. */
  relayInfo?: boolean | { fetch?: typeof fetch; timeoutMs?: number };
  /** Explicit diagnostics callback; disabled when omitted. Payloads and keys are never emitted. */
  debug?: DebugHandler;
}

/** One endpoint's direct NIP-46/NIP-44 transport. */
export class NostrConnection implements ConnectionChannel {
  readonly secretKey: Uint8Array;
  readonly publicKey: string;
  relays: string[];
  maxJsonBytes: number;
  readonly #scope: RelayScope;
  readonly #pendingReady = new Set<Promise<void>>();
  readonly #subscriptions = new Set<() => void>();
  readonly #relayCleanup = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #diagnostics = new Map<string, RelayDiagnostic>();
  readonly #debug: DebugHandler | undefined;
  readonly #authSigner: NostrAuthSigner | undefined;
  readonly #relayInfoEnabled: boolean;
  readonly #relayInfoConfig: { fetch?: typeof fetch; timeoutMs?: number };
  readonly #relayLimits = new Map<string, Nip46RelayLimits>();
  readonly #relayInfoPending = new Set<string>();
  readonly #cooldownUntil = new Map<string, number>();
  #cursor = 0;
  #infoReady: Promise<void> = Promise.resolve();

  constructor(options: NostrConnectionOptions) {
    this.secretKey = options.secretKey ?? generateSecretKey();
    this.publicKey = getPublicKey(this.secretKey);
    this.relays = relayList(options.relays);
    this.maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
    this.#debug = options.debug;
    this.#authSigner = options.authSigner;
    this.#relayInfoEnabled = Boolean(options.relayInfo);
    this.#relayInfoConfig = typeof options.relayInfo === 'object' && options.relayInfo
      ? options.relayInfo
      : {};
    if (!Number.isSafeInteger(this.maxJsonBytes) || this.maxJsonBytes < 1) {
      throw new Error('Transport JSON limit is invalid');
    }
    // An application auth signer is a distinct NIP-42 identity that cannot be
    // derived from the transport key, so give each such connection its own pool.
    const authKey = this.#authSigner ? `auth-signer:${randomId()}` : this.publicKey;
    this.#scope = new RelayScope(authKey, options.pool);
    this.#scope.retain(this.relays);
    this.#queueRelayInfo(this.relays);
    emitDebug(this.#debug, 'nostr.transport', 'created', {
      relays: this.relays.length,
      maxJsonBytes: this.maxJsonBytes,
    }, 'info');
  }

  async #loadRelayInfo(relays: readonly string[]): Promise<void> {
    const results = await Promise.allSettled(relays.map(async (relay) => ({
      relay,
      limits: await fetchNip46RelayLimits(relay, this.#relayInfoConfig),
    })));
    for (const result of results) {
      if (result.status === 'fulfilled') {
        this.#relayLimits.set(result.value.relay, result.value.limits);
      }
    }
  }

  #queueRelayInfo(relays: readonly string[]): void {
    if (!this.#relayInfoEnabled) return;
    const pending = relays.filter((relay) =>
      !this.#relayLimits.has(relay) && !this.#relayInfoPending.has(relay));
    if (!pending.length) return;
    for (const relay of pending) this.#relayInfoPending.add(relay);
    this.#infoReady = this.#infoReady
      .then(() => this.#loadRelayInfo(pending))
      .finally(() => pending.forEach((relay) => this.#relayInfoPending.delete(relay)));
  }

  async #signAuth(template: Parameters<typeof finalizeEvent>[0]) {
    return this.#authSigner
      ? this.#authSigner(template)
      : finalizeEvent(template, this.secretKey);
  }

  #targetLimits(relays: string[]): Nip46RelayLimits {
    return mergeNip46RelayLimits(relays.flatMap((relay) => {
      const limits = this.#relayLimits.get(relay);
      return limits ? [limits] : [];
    }));
  }

  #release(relay: string): void {
    if (!this.#scope.has(relay)) return;
    this.#scope.release([relay]);
    this.#diagnostics.delete(relay);
  }

  #diagnostic(relay: string): RelayDiagnostic {
    let diagnostic = this.#diagnostics.get(relay);
    if (diagnostic) return diagnostic;
    if (this.#diagnostics.size >= MAX_RELAY_DIAGNOSTICS) {
      const removable = [...this.#diagnostics.keys()].find((item) => !this.relays.includes(item));
      this.#diagnostics.delete(removable ?? this.#diagnostics.keys().next().value!);
    }
    diagnostic = { relay, publishes: 0, failures: 0 };
    this.#diagnostics.set(relay, diagnostic);
    return diagnostic;
  }

  /** Bounded relay snapshot. Collection is disabled unless `debug` was provided. */
  diagnostics(): readonly RelayDiagnostic[] {
    return Object.freeze([...this.#diagnostics.values()].map((item) => Object.freeze({ ...item })));
  }

  async ready(): Promise<void> {
    await this.#infoReady;
    await Promise.allSettled([...this.#pendingReady]);
  }

  setRelays(relays: string[]): void {
    const next = relayList(relays);
    const previousCount = this.relays.length;
    this.#scope.retain(next);
    this.relays = next;
    this.#queueRelayInfo(next);
    emitDebug(this.#debug, 'nostr.transport', 'relays_changed', {
      previous: previousCount,
      current: next.length,
    }, 'info');
    for (const relay of this.relays) {
      clearTimeout(this.#relayCleanup.get(relay));
      this.#relayCleanup.delete(relay);
    }
    if (!this.#scope.managed) {
      for (const relay of this.#diagnostics.keys()) {
        if (!this.relays.includes(relay)) this.#diagnostics.delete(relay);
      }
      return;
    }
    for (const relay of this.#scope.retained()) {
      if (this.relays.includes(relay)) continue;
      const previous = this.#relayCleanup.get(relay);
      if (previous !== undefined) clearTimeout(previous);
      const timer = setTimeout(() => {
        this.#relayCleanup.delete(relay);
        if (!this.relays.includes(relay)) this.#release(relay);
      }, 5_000);
      this.#relayCleanup.set(relay, timer);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
  }

  async send(recipientPubkey: string, plaintext: string, relays = this.relays): Promise<void> {
    const targets = relayList(relays);
    this.#queueRelayInfo(targets);
    await this.#infoReady;
    if (!HEX_32.test(recipientPubkey) || !plaintext.length || utf8Size(plaintext) > this.maxJsonBytes) {
      throw new Error('Nostr message is invalid');
    }
    const limits = this.#targetLimits(targets);
    emitDebug(this.#debug, 'nostr.transport', 'publish_started', {
      relays: targets.length,
      bytes: utf8Size(plaintext),
    });
    const key = nip44.v2.utils.getConversationKey(this.secretKey, recipientPubkey);
    const event = finalizeEvent({
      kind: NOSTR_CONNECT,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', recipientPubkey]],
      content: nip44.v2.encrypt(plaintext, key),
    }, this.secretKey);
    const frameBytes = utf8Size(JSON.stringify(['EVENT', event]));
    const contentChars = utf8Chars(event.content);
    if (frameBytes > limits.maxMessageBytes ||
        contentChars > limits.maxContentChars ||
        event.tags.length > limits.maxEventTags) {
      emitDebug(this.#debug, 'nostr.transport', 'publish_rejected', {
        reason: 'relay_limits', frameBytes, contentChars,
      }, 'warn');
      throw new Error('Nostr message exceeds relay limits');
    }
    const onauth = async (template: Parameters<typeof finalizeEvent>[0]) => this.#signAuth(template);
    const safeMessage = (error: unknown) => {
      const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Relay publish failed';
      return message
        .replaceAll(plaintext, '[redacted]')
        .replaceAll(event.id, '[event]')
        .replaceAll(event.content, '[ciphertext]')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .trim()
        .slice(0, 256) || 'Relay publish failed';
    };
    const now = Date.now();
    const ready = targets.filter((relay) => (this.#cooldownUntil.get(relay) ?? 0) <= now);
    const cooling = targets.filter((relay) => !ready.includes(relay));
    const start = this.#cursor++;
    const rotate = (list: string[]) => {
      if (!list.length) return list;
      const offset = start % list.length;
      return [...list.slice(offset), ...list.slice(0, offset)];
    };
    const errors: unknown[] = [];
    for (const relay of [...rotate(ready), ...rotate(cooling)]) {
      const index = targets.indexOf(relay);
      const diagnostic = this.#debug ? this.#diagnostic(relay) : undefined;
      if (diagnostic) diagnostic.publishes++;
      try {
        const attempts = this.#scope.pool.publish([relay], event, { onauth });
        const attempt = attempts[0];
        if (!attempt) throw new Error('Relay publish unavailable');
        await attempt;
        this.#cooldownUntil.delete(relay);
        if (diagnostic) diagnostic.lastSuccessAt = Date.now();
        emitDebug(this.#debug, 'nostr.transport', 'relay_publish_succeeded', { relay: index });
        emitDebug(this.#debug, 'nostr.transport', 'publish_succeeded', { relays: 1 }, 'info');
        return;
      } catch (error) {
        errors.push(error);
        this.#cooldownUntil.set(relay, Date.now() + RELAY_COOLDOWN_MS);
        const lastError = safeMessage(error);
        if (diagnostic) {
          diagnostic.failures++;
          diagnostic.lastFailureAt = Date.now();
          diagnostic.lastError = lastError;
        }
        emitDebug(this.#debug, 'nostr.transport', 'relay_publish_failed', {
          relay: index,
          error: lastError,
        }, 'warn');
      }
    }
    throw relayPublishError(new AggregateError(errors, 'all relays rejected publish'), safeMessage);
  }

  subscribe(handler: (senderPubkey: string, plaintext: string) => void): () => void {
    const seen = new Set<string>();
    const onauth = async (template: Parameters<typeof finalizeEvent>[0]) => this.#signAuth(template);
    let settle!: () => void;
    const ready = new Promise<void>((resolve) => { settle = resolve; });
    this.#pendingReady.add(ready);
    emitDebug(this.#debug, 'nostr.transport', 'subscription_started', {
      relays: this.relays.length,
    }, 'info');
    const done = () => { settle(); this.#pendingReady.delete(ready); };
    const subscription = this.#scope.pool.subscribeMany(this.relays, {
      kinds: [NOSTR_CONNECT], '#p': [this.publicKey], limit: 0,
    }, {
      onauth,
      oneose: done,
      onclose: done,
      onevent: (event: Event) => {
        if (seen.has(event.id) || !verifyEvent(event) || isExpiredEvent(event)) return;
        seen.add(event.id);
        if (seen.size > 1_024) seen.delete(seen.values().next().value!);
        try {
          let recipients = 0;
          let recipient: string | undefined;
          for (const tag of event.tags) {
            if (tag[0] !== 'p') continue;
            recipients++;
            recipient = tag[1];
          }
          // 2× the plaintext ceiling covers NIP-44 base64 expansion before decrypt.
          if (event.kind !== NOSTR_CONNECT || !HEX_32.test(event.pubkey) ||
              recipients !== 1 || recipient !== this.publicKey ||
              utf8Chars(event.content) > this.maxJsonBytes * 2) return;
          const key = nip44.v2.utils.getConversationKey(this.secretKey, event.pubkey);
          const plaintext = nip44.v2.decrypt(event.content, key);
          if (utf8Size(plaintext) <= this.maxJsonBytes) {
            emitDebug(this.#debug, 'nostr.transport', 'message_received', {
              bytes: utf8Size(plaintext),
            });
            handler(event.pubkey, plaintext);
          }
        } catch { /* Ignore invalid ciphertext. */ }
      },
    });
    const unsubscribe = () => {
      if (!this.#subscriptions.delete(unsubscribe)) return;
      done();
      subscription.close();
    };
    this.#subscriptions.add(unsubscribe);
    return unsubscribe;
  }

  close(): void {
    for (const unsubscribe of this.#subscriptions) unsubscribe();
    for (const timer of this.#relayCleanup.values()) clearTimeout(timer);
    this.#relayCleanup.clear();
    this.#scope.close();
    this.#diagnostics.clear();
    emitDebug(this.#debug, 'nostr.transport', 'closed', undefined, 'info');
  }
}
