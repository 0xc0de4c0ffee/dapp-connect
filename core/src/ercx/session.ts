import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { DebugHandler } from '../common/debug.ts';
import { utf8Size } from '../common/util.ts';
import type { ErcXChannel } from './channel.ts';
import { encodeBase64Url } from './base64url.ts';
import { createErcXSecret } from './secret.ts';
import {
  ERC_X_MAX_BATCH,
  ERC_X_MAX_EARLY_REQUESTS,
  ERC_X_MAX_PADDING_BYTES,
  ERC_X_MAX_RETENTION_SECONDS,
  ERC_X_MAX_PENDING,
  ERC_X_OPTIONAL_CONTROL_METHODS,
  ERC_X_VERSION,
  type ErcXConnectorUri,
  type ErcXChainId,
  type ErcXEnvelope,
  type ErcXProviderEvent,
  type ErcXRequest,
  type ErcXResponse,
  type ErcXSessionState,
  type ErcXRetention,
} from './types.ts';
import {
  isErcXControlMethod,
  isErcXHex64,
  isErcXMethodName,
  isErcXSessionMethod,
  parseErcXRequest,
  parseErcXResponse,
} from './validation.ts';
import {
  createErcXConnectorUri,
  normalizeErcXOrigin,
  normalizeErcXRelays,
  parseErcXConnectorUri,
  type ErcXUriOptions,
} from './uri.ts';

import type {
  ErcXHandler,
  ErcXSessionOptions,
  SessionConnectParams,
  SessionConnectResult,
} from './session-types.ts';
import { ErcXRequestTracker } from './session-requests.ts';
import { ErcXSelection } from './session-selection.ts';
import { ErcXReconnectCoordinator } from './session-reconnect.ts';
import { ErcXSessionStateMachine } from './session-state.ts';
import {
  BATCH_EXCLUDED,
  DEFAULT_TIMEOUT,
  ErcXBurnedInvite,
  ErcXDropRequest,
  ErcXProtocolError,
  ErcXReconnectSuperseded,
  asMethods,
  closedParams,
  emptyParams,
  intersect,
  sameRelays,
  timeoutOption,
  toError,
} from './session-utils.ts';
import { ErcXMethodRegistry, providerEvent } from './session-methods.ts';
import { ErcXPayloads, payloadPartsRoot } from './session-payload.ts';

export type { ErcXHandler, ErcXSessionOptions } from './session-types.ts';

/** `session_connect` and `session_reconnect` params/results are closed objects. */
const CONNECT_PARAMS = new Set([
  'version', 'role', 'secret', 'envelope', 'retention', 'relays', 'origin',
]);
const CONNECT_RESULT = new Set(['version', 'role', 'envelope', 'retention', 'relays']);
const RECONNECT_RESULT = new Set(['relays']);

interface ActiveWaiter {
  resolve: (state: ErcXSessionState) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Pairwise ERC-X session: URI pairing, directional admission, and JSON-RPC
 * dispatch over an `ErcXChannel`. Lifecycle is `idle -> connecting -> active`,
 * with `active <-> reconnecting` for key rotation and `closed` terminal. Pairing
 * transitions are attempt-scoped so a late publish cannot mutate a newer attempt.
 */
export class ErcXSession {
  publicKey: string;
  readonly role: string;
  readonly chainId: number;
  readonly profile: 'web3' | 'dapp' | 'whisper';
  readonly #channel: ErcXChannel;
  readonly #localRelays: string[];
  readonly #origin: string | undefined;
  readonly #connectTimeoutMs: number;
  readonly #requestTimeoutMs: number;
  readonly #paddingBytes: number;
  readonly #idleTimeoutMs: number;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #closing = false;
  readonly #debug: DebugHandler | undefined;
  readonly #selection = new ErcXSelection();
  readonly #optionalControls: Set<string>;
  readonly #methods: ErcXMethodRegistry;
  readonly #requests = new ErcXRequestTracker();
  readonly #payloads = new ErcXPayloads();
  #unsubscribe: (() => void) | undefined;
  readonly #machine: ErcXSessionStateMachine;
  /** Claimable invite secret; only the URI creator accepts `session_connect`. */
  #inviteSecret: string | undefined;
  #inviteExpiry: number | undefined;
  #earlyRequests: Array<{ sender: string; payload: string }> = [];
  #remotePubkey: string | undefined;
  #remoteRole: string | undefined;
  #relays: string[];
  #connectChainId: number;
  #envelope: ErcXEnvelope;
  #retention: ErcXRetention;
  #activeWaiters: ActiveWaiter[] = [];
  #pendingConnect: { relays: string[]; chainId: number; role: string } | undefined;
  #connectAttempt: string | undefined;
  #connectReplyPublished = false;
  #inboundInflight = 0;
  #confirmationTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #reconnect: ErcXReconnectCoordinator;

  constructor(options: ErcXSessionOptions) {
    if (!isErcXHex64(options.publicKey) || !options.role ||
        utf8Size(options.role) > 128) {
      throw new Error('ERC-X session options are invalid');
    }
    this.publicKey = options.publicKey;
    this.role = options.role;
    this.chainId = options.chainId ?? 1;
    if (!Number.isSafeInteger(this.chainId) || this.chainId < 1) {
      throw new Error('ERC-X chain ID is invalid');
    }
    if (options.profile !== undefined && options.profile !== 'web3' &&
        options.profile !== 'dapp' && options.profile !== 'whisper') {
      throw new Error('ERC-X profile is invalid');
    }
    this.profile = options.profile ?? 'web3';
    const optionalControls = options.optionalControls ??
      ERC_X_OPTIONAL_CONTROL_METHODS.filter((method) =>
        method !== 'session_event' || this.profile !== 'whisper');
    if (new Set(optionalControls).size !== optionalControls.length ||
        optionalControls.some((method) =>
          !ERC_X_OPTIONAL_CONTROL_METHODS.includes(method) ||
          (method === 'session_event' && this.profile === 'whisper'))) {
      throw new Error('ERC-X optional controls are invalid');
    }
    this.#optionalControls = new Set(optionalControls);
    this.#methods = new ErcXMethodRegistry(this.profile, this.#selection);
    this.#channel = options.channel;
    this.#localRelays = normalizeErcXRelays(options.relays);
    this.#relays = [...this.#localRelays];
    this.#connectChainId = this.chainId;
    this.#origin = options.origin === undefined ? undefined : normalizeErcXOrigin(options.origin);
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
    this.#idleTimeoutMs = options.idleTimeoutMs ?? 0;
    if (!Number.isSafeInteger(this.#idleTimeoutMs) || this.#idleTimeoutMs < 0) {
      throw new Error('ERC-X idle timeout is invalid');
    }
    this.#connectTimeoutMs = timeoutOption(
      options.connectTimeoutMs, DEFAULT_TIMEOUT, 'ERC-X connect timeout',
    );
    this.#requestTimeoutMs = timeoutOption(
      options.requestTimeoutMs, DEFAULT_TIMEOUT, 'ERC-X request timeout',
    );
    this.#paddingBytes = options.paddingBytes ?? 0;
    if (!Number.isSafeInteger(this.#paddingBytes) ||
        this.#paddingBytes < 0 || this.#paddingBytes > ERC_X_MAX_PADDING_BYTES) {
      throw new Error('ERC-X padding byte count is invalid');
    }
    this.#debug = options.debug;
    this.#machine = new ErcXSessionStateMachine({
      localRole: this.role, localPubkey: this.publicKey,
      relays: this.#relays, chainId: this.chainId,
      envelope: this.#envelope, retention: this.#retention,
    });
    this.#reconnect = new ErcXReconnectCoordinator(this.#machine);
  }

  get state(): ErcXSessionState {
    return this.#machine.snapshot;
  }

  get relays(): string[] {
    return [...this.#relays];
  }

  get selectedInbound(): string[] {
    return this.#selection.inbound();
  }

  get selectedOutbound(): string[] {
    return this.#selection.outbound();
  }

  handle(method: string, handler: ErcXHandler): void {
    if (!isErcXMethodName(method) || isErcXSessionMethod(method)) {
      throw new Error('ERC-X method is reserved or invalid');
    }
    this.#methods.handle(method, handler);
  }

  onEvent(handler: (event: ErcXProviderEvent) => void): void {
    this.#methods.onEvent(handler);
  }

  capabilities(): string[] {
    return [...this.#methods.capabilities(), ...this.#optionalControls].sort();
  }

  async remoteCapabilities(): Promise<string[]> {
    const response = await this.#send(this.#remote(), 'session_capabilities', {});
    if (response.error) throw this.#error(response);
    const methods = (response.result as { methods?: unknown })?.methods;
    return asMethods(methods);
  }

  /** Create an initiator URI and subscribe before exposing it. */
  async createInvite(options: Omit<ErcXUriOptions, 'role' | 'relays' | 'secret'>): Promise<string> {
    if (this.#machine.status !== 'idle' || this.#unsubscribe) {
      throw new Error('ERC-X session is not idle');
    }
    if (options.scheme !== this.profile) {
      throw new Error('ERC-X scheme does not match the session profile');
    }
    const secret = createErcXSecret();
    this.#inviteSecret = secret;
    this.#inviteExpiry = options.expiry;
    this.#machine.toConnecting();
    try {
      this.#channel.setRelays?.(this.#localRelays);
      this.#applyEnvelope(options.envelope, options.retention);
      this.#subscribe();
      const uri = createErcXConnectorUri({
        ...options,
        role: this.role,
        relays: this.#localRelays,
        secret,
        envelope: this.#envelope,
        retention: this.#retention,
        ...(options.authority === this.publicKey
          ? {}
          : { pubkey: this.publicKey }),
      });
      this.#connectChainId = parseErcXConnectorUri(uri).chainId;
      await this.#channel.ready?.();
      this.#debug?.({
        at: Date.now(), scope: 'ercx.session', action: 'invite_created', level: 'info',
        details: { relays: this.#relays.length },
      });
      return uri;
    } catch (error) {
      this.#resetToIdle();
      throw error;
    }
  }

  /** Responder side: consume an invitation, intersect relays, and connect. */
  async accept(uri: string, options: { origin?: string } = {}): Promise<ErcXSessionState> {
    if (this.#machine.status !== 'idle' || this.#unsubscribe) {
      throw new Error('ERC-X session is not idle');
    }
    const parsed = parseErcXConnectorUri(uri);
    if (parsed.scheme !== this.profile) {
      throw new Error('ERC-X scheme does not match the session profile');
    }
    if (parsed.expiry !== undefined && parsed.expiry <= Math.floor(Date.now() / 1000)) {
      throw new Error('ERC-X invitation has expired');
    }
    this.#remotePubkey = parsed.pubkey ?? parsed.authority;
    this.#remoteRole = parsed.role;
    this.#relays = intersect(this.#localRelays, parsed.relays);
    this.#machine.toConnecting({
      remoteRole: this.#remoteRole,
      remotePubkey: this.#remotePubkey,
      ...(parsed.origin === undefined ? {} : { remoteOrigin: parsed.origin }),
      relays: this.#relays,
      chainId: parsed.chainId,
      envelope: parsed.envelope,
      retention: parsed.retention,
    });
    try {
      this.#channel.setRelays?.(this.#relays);
      this.#applyEnvelope(parsed.envelope, parsed.retention);
      this.#subscribe();
      await this.#channel.ready?.();
      const params: SessionConnectParams = {
        version: ERC_X_VERSION, role: this.role, secret: parsed.secret,
        envelope: this.#envelope,
        retention: this.#retention,
        relays: [...this.#localRelays],
        ...(options.origin ?? this.#origin
          ? { origin: normalizeErcXOrigin((options.origin ?? this.#origin)!) }
          : {}),
      };
      const response = await this.#send(parsed.pubkey ?? parsed.authority, 'session_connect', params);
      if (response.error) throw this.#error(response);
      const result = response.result as SessionConnectResult;
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          Object.keys(result).some((key) => !CONNECT_RESULT.has(key)) ||
          result.version !== '1' || result.envelope !== this.#envelope ||
          result.retention !== this.#retention ||
          result.role !== parsed.role) {
        throw new Error('ERC-X connect result is invalid');
      }
      const acceptedRelays = normalizeErcXRelays(result.relays);
      if (acceptedRelays.some((relay) => !this.#relays.includes(relay))) {
        throw new Error('ERC-X connect relays are outside the invitation intersection');
      }
      this.#relays = acceptedRelays;
      this.#channel.setRelays?.(acceptedRelays);
      await this.#channel.ready?.();
      // The inviter stays pending until it has replied to this ping. Do not
      // dispatch application work merely because the connect reply arrived.
      if (this.profile !== 'web3') {
        const confirmation = await this.#send(this.#remotePubkey!, 'session_ping', {}, {
          timeoutMs: Math.min(this.#connectTimeoutMs, 5_000),
        });
        if (confirmation.error || confirmation.result !== true) {
          throw new Error('ERC-X connect confirmation failed');
        }
      }
      this.#activate(acceptedRelays, parsed.chainId, parsed.role);
      return this.state;
    } catch (error) {
      this.#resetToIdle();
      throw error;
    }
  }

  async waitForSession(timeoutMs = this.#connectTimeoutMs): Promise<ErcXSessionState> {
    timeoutMs = timeoutOption(timeoutMs, this.#connectTimeoutMs, 'ERC-X session timeout');
    if (this.#machine.status === 'active') return this.state;
    return new Promise((resolve, reject) => {
      const waiter: ActiveWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.#activeWaiters.indexOf(waiter);
          if (index >= 0) this.#activeWaiters.splice(index, 1);
          if (this.#pendingConnect && this.#activeWaiters.length === 0) this.#resetToIdle();
          reject(new Error('ERC-X session timed out'));
        }, timeoutMs),
      };
      this.#activeWaiters.push(waiter);
    });
  }

  async select(methods: string[]): Promise<string[]> {
    const response = await this.#send(this.#remote(), 'session_select', { methods });
    if (response.error) throw this.#error(response);
    return this.#selection.selectOutgoing(
      (response.result as { methods?: unknown })?.methods, methods,
    );
  }

  async request(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.#machine.status !== 'active') throw new Error('ERC-X session is not active');
    if (isErcXControlMethod(method) || !this.#selection.hasOutbound(method)) {
      throw new Error(`ERC-X method is not selected: ${method}`);
    }
    const response = await this.#send(this.#remote(), method, params, options);
    if (response.error) throw this.#error(response);
    return response.result;
  }

  /** Explicit large-request path; only available after both payload controls are selected. */
  async requestLarge(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.#machine.status !== 'active' || !this.#selection.hasOutbound(method) ||
        isErcXControlMethod(method) ||
        !this.#selection.hasOutbound('session_payload_part') ||
        !this.#selection.hasOutbound('session_payload_commit')) {
      throw new Error('ERC-X payload methods are not selected');
    }
    const bytes = new TextEncoder().encode(JSON.stringify({
      method,
      ...(params === undefined ? {} : { params }),
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
    }));
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) {
      throw new Error('ERC-X payload exceeds the byte limit');
    }
    const transfer = bytesToHex(randomBytes(32));
    let low = 1;
    let high = Math.min(16_384, bytes.length);
    const recipient = this.#remote();
    while (low < high) {
      const size = Math.ceil((low + high + 1) / 2);
      const candidate = JSON.stringify({
        id: Number.MAX_SAFE_INTEGER, method: 'session_payload_part',
        params: {
          transfer, index: 255, count: 256, sha256: 'f'.repeat(64),
          data: encodeBase64Url(new Uint8Array(size)),
        },
        ...(this.#paddingBytes === 0 ? {} : {
          padding: encodeBase64Url(new Uint8Array(this.#paddingBytes)),
        }),
      });
      if (!this.#channel.canSend || await this.#channel.canSend(recipient, candidate, this.#relays)) low = size;
      else high = size - 1;
    }
    const chunkSize = this.#channel.canSend ? low : Math.min(low, 1024);
    if (this.#channel.canSend && !await this.#channel.canSend(recipient, JSON.stringify({
      id: Number.MAX_SAFE_INTEGER, method: 'session_payload_part',
      params: { transfer, index: 255, count: 256, sha256: 'f'.repeat(64),
        data: encodeBase64Url(new Uint8Array(chunkSize)) },
      ...(this.#paddingBytes === 0 ? {} : { padding: encodeBase64Url(new Uint8Array(this.#paddingBytes)) }),
    }), this.#relays)) throw new Error('ERC-X relay cannot fit a payload part');
    const count = Math.ceil(bytes.length / chunkSize);
    if (count > 256) throw new Error('ERC-X payload needs too many parts');
    const parts = Array.from({ length: count }, (_, index) =>
      bytes.slice(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize)));
    const sendPart = async (index: number) => {
      const part = parts[index]!;
      const response = await this.#send(recipient, 'session_payload_part', {
        transfer, index, count, sha256: bytesToHex(sha256(part)),
        data: encodeBase64Url(part),
      }, options);
      if (response.error) throw this.#error(response);
      if ((response.result as { accepted?: unknown })?.accepted !== true) {
        throw new Error('ERC-X payload part was not acknowledged');
      }
    };
    for (let start = 0; start < count; start += 4) {
      await Promise.all(parts.slice(start, start + 4).map((_, offset) => sendPart(start + offset)));
    }
    const manifest = {
      transfer, count, totalBytes: bytes.length,
      sha256: bytesToHex(sha256(bytes)), partsRoot: payloadPartsRoot(parts),
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await this.#send(recipient, 'session_payload_commit', manifest, options);
      if (response.error) throw this.#error(response);
      const value = response.result as { missing?: unknown; response?: unknown } | undefined;
      if (value?.response !== undefined) {
        const result = parseErcXResponse(value.response);
        if (result.error) throw this.#error(result);
        return result.result;
      }
      if (!Array.isArray(value?.missing) || value.missing.length > count ||
          value.missing.some((index) => !Number.isSafeInteger(index) ||
            index < 0 || index >= count)) {
        throw new Error('ERC-X payload commit reply is invalid');
      }
      for (const index of value.missing as number[]) await sendPart(index);
    }
    throw new Error('ERC-X payload is incomplete');
  }

  async reconnect(options: { relays?: string[] } = {}): Promise<ErcXSessionState> {
    if (this.#machine.status !== 'active') throw new Error('ERC-X session is not active');
    if (!this.#selection.hasOutbound('session_reconnect')) {
      throw new Error('ERC-X method is not selected: session_reconnect');
    }
    if (this.#requests.size || this.#inboundInflight) {
      throw new Error('ERC-X reconnect is busy');
    }
    const rotation = this.#channel.createRotation?.();
    if (!rotation) throw new Error('ERC-X channel does not support key rotation');
    const relays = options.relays === undefined
      ? undefined
      : normalizeErcXRelays(options.relays);
    const outgoing = this.#reconnect.beginOutgoing();
    let response: ErcXResponse;
    try {
      response = await Promise.race([
        this.#send(this.#remote(), 'session_reconnect', {
          pubkey: rotation.publicKey,
          ...(relays === undefined ? {} : { relays }),
        }),
        new Promise<never>((_, reject) => {
          outgoing.cancel = () => reject(new ErcXReconnectSuperseded());
        }),
      ]);
    } catch (error) {
      if (error instanceof ErcXReconnectSuperseded) return await this.#reconnect.wait();
      throw error;
    } finally {
      this.#reconnect.clearOutgoing(outgoing);
    }
    if (response.error) throw this.#error(response);
    let nextRelays: string[];
    try {
      const result = response.result as { relays?: unknown } | undefined;
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          Object.keys(result).some((key) => !RECONNECT_RESULT.has(key))) {
        throw new Error('ERC-X reconnect result is invalid');
      }
      const sessionRelays = normalizeErcXRelays(result.relays as string[]);
      const allowed = new Set(relays ?? this.#relays);
      if (sessionRelays.some((relay) => !allowed.has(relay))) {
        throw new Error('ERC-X reconnect result is invalid');
      }
      nextRelays = intersect(this.#localRelays, sessionRelays);
    } catch {
      this.#cleanup();
      throw new Error('ERC-X reconnect result is invalid');
    }
    rotation.apply();
    this.publicKey = rotation.publicKey;
    // Staged payload parts were authenticated by the previous transport key.
    this.#payloads.clear();
    let overlap: (() => void) | undefined;
    try {
      overlap = this.#subscribeExtra(nextRelays);
      this.#relays = nextRelays;
      this.#machine.beginOutgoingReconnect(this.publicKey, this.#relays);
      await this.#channel.ready?.();
      const confirmation = await this.#send(this.#remote(), 'session_ping', {}, { timeoutMs: 5_000 });
      if (confirmation.error || confirmation.result !== true) {
        throw new Error('ERC-X reconnect confirmation failed');
      }
      const oldUnsubscribe = this.#unsubscribe;
      this.#unsubscribe = overlap;
      oldUnsubscribe?.();
      this.#channel.setRelays?.(this.#relays);
      this.#machine.finishReconnecting({ remotePubkey: this.#remotePubkey!, relays: this.#relays });
      this.#touch();
      return this.state;
    } catch (error) {
      overlap?.();
      this.#cleanup();
      throw error;
    }
  }

  async ping(): Promise<void> {
    const response = await this.#send(this.#remote(), 'session_ping', {});
    if (response.error || response.result !== true) throw new Error('ERC-X ping failed');
  }

  async emit(event: ErcXProviderEvent): Promise<void> {
    if (this.profile === 'whisper') throw new Error('ERC-X events require the EVM profile');
    if (!this.#selection.hasOutbound('session_event')) {
      throw new Error('ERC-X method is not selected: session_event');
    }
    const response = await this.#send(this.#remote(), 'session_event', providerEvent(event));
    if (response.error || response.result !== true) throw new Error('ERC-X event failed');
  }

  async batch(
    requests: ErcXRequest[],
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<ErcXResponse[]> {
    if (!this.#selection.hasOutbound('session_batch')) {
      throw new Error('ERC-X method is not selected: session_batch');
    }
    if (requests.length < 1 || requests.length > ERC_X_MAX_BATCH) {
      throw new Error('ERC-X batch is invalid');
    }
    const ids = new Set<number>();
    for (const request of requests) {
      if (ids.has(request.id) || isErcXControlMethod(request.method) ||
          BATCH_EXCLUDED.has(request.method) || !this.#selection.hasOutbound(request.method)) {
        throw new Error('ERC-X batch item is invalid');
      }
      ids.add(request.id);
    }
    const response = await this.#send(this.#remote(), 'session_batch', { requests }, options);
    if (response.error) throw this.#error(response);
    const results = (response.result as { results?: unknown })?.results;
    if (!Array.isArray(results) || results.length !== requests.length) {
      throw new Error('ERC-X batch result is invalid');
    }
    return Promise.all(results.map((item) => Promise.resolve(parseErcXResponse(item))));
  }

  async close(): Promise<void> {
    if (this.#machine.status === 'closed' || this.#closing) return;
    this.#closing = true;
    if (this.#machine.status === 'active' && this.#remotePubkey) {
      try {
        await this.#send(this.#remote(), 'session_close', {}, { timeoutMs: 5_000 });
      } catch { /* Local cleanup still proceeds after a failed close handshake. */ }
    }
    this.#cleanup();
  }

  #touch(): void {
    if (this.#closing || this.#idleTimeoutMs === 0 || this.#machine.status !== 'active') return;
    if (this.#idleTimer !== undefined) clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined;
      if (this.#machine.status === 'active') void this.close();
    }, this.#idleTimeoutMs);
  }

  #activate(relays: string[], chainId: number, remoteRole: string): void {
    let sessionRelays: string[];
    try { sessionRelays = normalizeErcXRelays(relays); } catch { throw new Error('ERC-X relays are invalid'); }
    this.#relays = intersect(this.#localRelays, sessionRelays);
    this.#channel.setRelays?.(this.#relays);
    this.#remoteRole = remoteRole;
    this.#machine.toActive({
      remotePubkey: this.#remotePubkey!, remoteRole, relays: this.#relays, chainId,
    });
    const waiters = this.#activeWaiters;
    this.#activeWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(this.state);
    }
    this.#touch();
    // Requests pipelined by the bound peer while connecting replay in order.
    const early = this.#earlyRequests;
    this.#earlyRequests = [];
    let chain: Promise<void> = Promise.resolve();
    for (const item of early) {
      chain = chain.then(() => this.#receive(item.sender, item.payload)).catch(() => undefined);
    }
  }

  #subscribe(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.#subscribeExtra();
  }

  #applyEnvelope(envelope?: ErcXEnvelope, retention?: ErcXRetention): void {
    const nextEnvelope = envelope ?? this.#envelope;
    if (nextEnvelope !== 'nip59' && nextEnvelope !== 'nip44') {
      throw new Error('ERC-X envelope is invalid');
    }
    const nextRetention = retention ?? (this.#envelope === 'nip59' ? this.#retention : 0);
    if (!Number.isSafeInteger(nextRetention) || nextRetention < 0 ||
        nextRetention > ERC_X_MAX_RETENTION_SECONDS) {
      throw new Error('ERC-X retention is invalid');
    }
    if (nextEnvelope === 'nip44' && nextRetention !== 0) {
      throw new Error('ERC-X direct mode requires retention=0');
    }
    if (this.#channel.setEnvelope) this.#channel.setEnvelope(nextEnvelope, nextRetention);
    else if (nextEnvelope !== 'nip59' || nextRetention !== 0) {
      throw new Error('ERC-X envelope is not supported');
    }
    this.#envelope = nextEnvelope;
    this.#retention = nextRetention;
    this.#machine.update({ envelope: nextEnvelope, retention: nextRetention });
  }

  #subscribeExtra(relays: string[] = this.#relays): () => void {
    const handler = (sender: string, payload: string) => {
      void this.#receive(sender, payload).catch(() => undefined);
    };
    if (sameRelays(relays, this.#relays)) return this.#channel.subscribe(handler);
    if (!this.#channel.subscribeOn) {
      throw new Error('ERC-X relay overlap is not supported');
    }
    return this.#channel.subscribeOn(relays, handler);
  }

  #parseRecord(payload: string): Record<string, unknown> | undefined {
    let value: unknown;
    try { value = JSON.parse(payload); } catch {
      if (this.#machine.status === 'active') this.#protocolError();
      return undefined;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (this.#machine.status === 'active') this.#protocolError();
      return undefined;
    }
    return value as Record<string, unknown>;
  }

  #receiveResponse(sender: string, record: Record<string, unknown>): void {
    if (!this.#remotePubkey || sender !== this.#remotePubkey) return;
    let response: ErcXResponse;
    try { response = parseErcXResponse(record); } catch {
      this.#protocolError();
      return;
    }
    const pending = this.#requests.take(response.id);
    if (!pending) {
      if (!this.#requests.hasCompleted(response.id)) this.#protocolError();
      return;
    }
    this.#requests.markCompleted(response.id);
    clearTimeout(pending.timer);
    pending.resolve(response);
  }

  async #receive(sender: string, payload: string): Promise<void> {
    if (this.#machine.status === 'active' && sender !== this.#remotePubkey) return;
    if (this.#machine.status === 'active') this.#touch();
    const record = this.#parseRecord(payload);
    if (!record) return;
    if (!Object.hasOwn(record, 'method')) {
      this.#receiveResponse(sender, record);
      return;
    }
    await this.#receiveRequest(sender, payload, record);
  }

  async #receiveRequest(
    sender: string,
    payload: string,
    record: Record<string, unknown>,
  ): Promise<void> {
    if (this.#machine.status === 'active' && sender !== this.#remotePubkey) return;
    if (this.#machine.status === 'reconnecting' && sender !== this.#remotePubkey &&
        sender !== this.#reconnect.incoming?.newRemotePubkey) return;
    let request: ErcXRequest;
    try { request = parseErcXRequest(record); } catch {
      if (this.#machine.status === 'active') this.#protocolError();
      return;
    }
    if (this.#machine.status === 'connecting' && request.method !== 'session_connect' &&
        !(request.method === 'session_ping' && this.#pendingConnect &&
          this.#connectReplyPublished && this.#connectAttempt === sender &&
          sender === this.#remotePubkey)) {
      if (this.#remotePubkey && sender === this.#remotePubkey &&
          this.#earlyRequests.length < ERC_X_MAX_EARLY_REQUESTS) {
        this.#earlyRequests.push({ sender, payload });
      }
      return;
    }
    // `session_connect` while connecting is one-shot via the secret claim;
    // skipping dedupe there prevents unauthenticated floods from filling the
    // table. After activation, replay a duplicate connect through dedupe so a
    // late stored copy cannot close a live session.
    const connectingConnect = this.#machine.status === 'connecting' &&
      request.method === 'session_connect';
    if (!connectingConnect && !this.#requests.markReceived(sender, request.id)) return;
    // Only application execution blocks reconnect; controls dispatch inline.
    const inflight = !isErcXControlMethod(request.method);
    if (inflight) this.#inboundInflight++;
    let response: ErcXResponse;
    try {
      response = await this.#invoke(sender, request);
    } catch (error) {
      if (error instanceof ErcXBurnedInvite) {
        this.#resetToIdle();
        return;
      }
      if (error instanceof ErcXDropRequest) return;
      if (error instanceof ErcXProtocolError) {
        this.#protocolError();
        return;
      }
      response = { id: request.id, error: toError(error) };
    } finally {
      if (inflight) this.#inboundInflight--;
    }
    await this.#publish(sender, request, response);
  }

  async #publish(sender: string, request: ErcXRequest, response: ErcXResponse): Promise<void> {
    const wireResponse = this.#paddingBytes === 0
      ? response
      : {
          ...response,
          padding: encodeBase64Url(randomBytes(this.#paddingBytes)),
        };
    // The pairing attempt is captured before the awaited publish; a delayed
    // resolution from an expired attempt must not touch its replacement.
    const attempt = this.#connectAttempt;
    let wire: string;
    try {
      wire = JSON.stringify(wireResponse);
    } catch {
      // A non-serializable handler result must not silently drop the response.
      wire = JSON.stringify({
        id: response.id,
        error: { code: -32603, message: 'ERC-X response is not serializable' },
      });
    }
    try {
      await this.#channel.send(sender, wire, this.#relays);
    } catch {
      // A failed response publish is transient, never a protocol error.
      if (request.method === 'session_connect' && attempt === this.#connectAttempt) {
        this.#resetToIdle();
      } else if (request.method === 'session_close' && this.#machine.status !== 'idle') {
        this.#cleanup();
      }
      return;
    }
    this.#afterResponse(request, response, attempt);
  }

  /** Post-publish handshake transitions; attempt-scoped to the capture above. */
  #afterResponse(request: ErcXRequest, response: ErcXResponse, attempt: string | undefined): void {
    if (request.method === 'session_ping' && this.#pendingConnect &&
        attempt === this.#connectAttempt && !response.error) {
      this.#finishConnect();
      return;
    }
    if (request.method === 'session_connect' && !response.error &&
        attempt === this.#connectAttempt && this.profile === 'web3') {
      this.#finishConnect();
      return;
    }
    if (request.method === 'session_connect' && !response.error &&
        attempt === this.#connectAttempt) {
      this.#connectReplyPublished = true;
      // A relay can deliver the Accept before it acknowledges the publish.
      // Process only the early confirmation now; application work stays queued.
      const ready: Array<{ sender: string; payload: string }> = [];
      this.#earlyRequests = this.#earlyRequests.filter((item) => {
        if ((JSON.parse(item.payload) as { method?: string }).method !== 'session_ping') return true;
        ready.push(item);
        return false;
      });
      for (const item of ready) void this.#receive(item.sender, item.payload);
      return;
    }
    if (request.method === 'session_close' && !response.error &&
        this.#machine.status !== 'idle') {
      this.#cleanup();
    }
  }

  async #invoke(sender: string, request: ErcXRequest): Promise<ErcXResponse> {
    try {
      if (this.#machine.status === 'connecting' && this.#pendingConnect &&
          this.#connectReplyPublished && request.method === 'session_ping' &&
          sender === this.#remotePubkey) {
        emptyParams(request.params);
        return { id: request.id, result: true };
      }
      if (request.method === 'session_connect') {
        if (this.#machine.status !== 'connecting') throw new ErcXProtocolError('ERC-X connect is not expected');
        const result = await this.#connectRequest(sender, request);
        // Record the accepted connect so a stored copy replayed after
        // activation is dropped instead of closing the live session.
        this.#requests.markReceived(sender, request.id);
        return { id: request.id, result };
      }
      const incoming = this.#reconnect.incoming;
      if (this.#machine.status === 'reconnecting' && incoming) {
        if (request.method === 'session_ping' && sender === incoming.newRemotePubkey) {
          emptyParams(request.params);
          const next = this.#reconnect.takeIncoming()!;
          this.#remotePubkey = next.newRemotePubkey;
          this.#relays = next.relays;
          // Staged payload parts belonged to the previous transport key.
          this.#payloads.clear();
          if (next.overlap) {
            const oldUnsubscribe = this.#unsubscribe;
            this.#unsubscribe = next.overlap;
            oldUnsubscribe?.();
          }
          this.#channel.setRelays?.(this.#relays);
          this.#machine.finishReconnecting({
            remotePubkey: this.#remotePubkey!, relays: this.#relays,
          });
          this.#touch();
          this.#reconnect.settle();
          return { id: request.id, result: true };
        }
        if (request.method === 'session_close' && sender === this.#remotePubkey) {
          return { id: request.id, result: true };
        }
        if (request.method === 'session_reconnect') {
          if (this.#requests.size > (this.#reconnect.outgoing ? 1 : 0) ||
              this.#inboundInflight) {
            const busy = new Error('ERC-X reconnect is busy') as Error & { code?: number };
            busy.code = -32002;
            throw busy;
          }
          throw new ErcXProtocolError('ERC-X reconnect is not expected');
        }
        throw new ErcXProtocolError('ERC-X request is invalid during reconnect');
      }
      if (this.#machine.status !== 'active') throw new Error('ERC-X session is not active');
      if (sender !== this.#remotePubkey) throw new Error('ERC-X sender is not bound');
      if (isErcXSessionMethod(request.method) && !isErcXControlMethod(request.method)) {
        return { id: request.id, error: { code: 4200, message: 'Unknown session method' } };
      }
      if (request.method === 'session_event' && this.profile === 'whisper') {
        return { id: request.id, error: { code: 4200, message: 'ERC-X events require the EVM profile' } };
      }
      if (ERC_X_OPTIONAL_CONTROL_METHODS.includes(request.method) &&
          (!this.#optionalControls.has(request.method) ||
           !this.#selection.hasInbound(request.method))) {
        return { id: request.id, error: { code: 4100, message: 'Method is not selected' } };
      }
      switch (request.method) {
        case 'session_ping':
          emptyParams(request.params);
          return { id: request.id, result: true };
        case 'session_close':
          emptyParams(request.params);
          return { id: request.id, result: true };
        case 'session_capabilities':
          emptyParams(request.params);
          return { id: request.id, result: { methods: this.capabilities() } };
        case 'session_select': {
          const params = closedParams(request.params, ['methods']);
          let accepted: string[];
          try {
            accepted = this.#selection.selectIncoming(
              params.methods,
              (method) => this.#methods.has(method) ||
                this.#optionalControls.has(method),
            );
          } catch (error) {
            throw new ErcXProtocolError(error instanceof Error ? error.message : 'ERC-X selection is invalid');
          }
          return { id: request.id, result: { methods: accepted } };
        }
        case 'session_event':
          if (this.#methods.profile === 'whisper') {
            return {
              id: request.id,
              error: { code: 4200, message: 'ERC-X events require the EVM profile' },
            };
          }
          try {
            return { id: request.id, result: this.#methods.acceptEvent(request.params) };
          } catch (error) {
            throw new ErcXProtocolError(error instanceof Error ? error.message : 'ERC-X event is invalid');
          }
        case 'session_batch':
          return {
            id: request.id,
            result: { results: await this.#methods.batch(request) },
          };
        case 'session_payload_part':
          return { id: request.id, result: this.#payloads.part(request.params) };
        case 'session_payload_commit': {
          const committed = await this.#payloads.commit(request.params, async (plaintext) => {
            const value = JSON.parse(plaintext) as Record<string, unknown>;
            if (!value || typeof value !== 'object' || Array.isArray(value) ||
                Object.keys(value).some((key) => !['method', 'params', 'chainId'].includes(key))) {
              throw new Error('ERC-X reconstructed request is invalid');
            }
            const inner = parseErcXRequest({ ...value, id: request.id });
            if (isErcXSessionMethod(inner.method)) {
              throw new Error('ERC-X payload cannot contain controls');
            }
            return this.#methods.application(inner);
          });
          return { id: request.id, result: 'missing' in committed
            ? committed : { response: committed.result } };
        }
        case 'session_reconnect': {
          const outgoing = this.#reconnect.outgoing;
          if (outgoing && this.#remotePubkey) {
            if (this.publicKey < this.#remotePubkey) {
              const busy = new Error('ERC-X reconnect is busy') as Error & { code?: number };
              busy.code = -32002;
              throw busy;
            }
            outgoing.cancel?.();
          }
          if (this.#requests.size > (this.#reconnect.outgoing ? 1 : 0) ||
              this.#inboundInflight) {
            const busy = new Error('ERC-X reconnect is busy') as Error & { code?: number };
            busy.code = -32002;
            throw busy;
          }
          const params = closedParams(request.params, ['pubkey', 'relays']);
          if (!isErcXHex64(params.pubkey) ||
              (params.relays !== undefined && !Array.isArray(params.relays))) {
            throw new ErcXProtocolError('ERC-X reconnect request is invalid');
          }
          const requested = params.relays === undefined
            ? this.#relays
            : normalizeErcXRelays(params.relays as string[]);
          const relays = intersect(this.#localRelays, requested);
          const overlap = sameRelays(relays, this.#relays)
            ? undefined
            : this.#subscribeExtra(relays);
          this.#reconnect.beginIncoming(
            { newRemotePubkey: params.pubkey as string, relays, ...(overlap ? { overlap } : {}) },
            Math.min(this.#connectTimeoutMs, 5_000),
            () => { if (this.#machine.status === 'reconnecting') this.#cleanup(); },
          );
          this.#machine.beginIncomingReconnect();
          return { id: request.id, result: { relays } };
        }
        default:
          return await this.#methods.application(request);
      }
    } catch (error) {
      if (error instanceof ErcXProtocolError || error instanceof ErcXDropRequest) throw error;
      return { id: request.id, error: toError(error) };
    }
  }

  async #connectRequest(sender: string, request: ErcXRequest): Promise<SessionConnectResult> {
    const secret = this.#inviteSecret;
    if (this.#machine.status !== 'connecting' || !secret) {
      throw new ErcXDropRequest('ERC-X connect is not expected');
    }
    // Any malformed, wrong-secret, expired, or mismatched request is dropped
    // silently: an unauthenticated sender gets no oracle and no state change.
    const params = request.params as Partial<SessionConnectParams> | undefined;
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
        Object.keys(params).some((key) => !CONNECT_PARAMS.has(key)) ||
        params.version !== '1' || params.envelope !== this.#envelope ||
        params.retention !== this.#retention || params.secret !== secret ||
        typeof params.role !== 'string' || !params.role ||
        utf8Size(params.role) > 128 ||
        !Array.isArray(params.relays)) {
      throw new ErcXDropRequest('ERC-X connect request is invalid');
    }
    if (this.#inviteExpiry !== undefined &&
        this.#inviteExpiry <= Math.floor(Date.now() / 1000)) {
      throw new ErcXDropRequest('ERC-X invite has expired');
    }
    let origin: string | undefined;
    try {
      origin = params.origin === undefined ? undefined : normalizeErcXOrigin(params.origin);
    } catch {
      throw new ErcXDropRequest('ERC-X connect request is invalid');
    }
    // The first fully valid request claims the one-time secret atomically;
    // later connects are dropped even with the same secret.
    this.#inviteSecret = undefined;
    this.#remotePubkey = sender;
    this.#remoteRole = params.role;
    if (origin !== undefined) this.#machine.update({ remoteOrigin: origin });
    let relays: string[];
    try {
      relays = intersect(this.#localRelays, normalizeErcXRelays(params.relays));
    } catch {
      throw new ErcXBurnedInvite('ERC-X relay intersection is empty');
    }
    this.#relays = relays;
    this.#channel.setRelays?.(relays);
    const result: SessionConnectResult = {
      version: '1', role: this.role, envelope: this.#envelope,
      retention: this.#retention,
      relays,
    };
    this.#pendingConnect = { relays, chainId: this.#connectChainId, role: params.role };
    this.#connectAttempt = sender;
    this.#connectReplyPublished = false;
    // One bounded deadline covers publication and confirmation, so a stalled
    // Accept publish cannot hold the claimed invitation open indefinitely.
    if (this.#confirmationTimer !== undefined) clearTimeout(this.#confirmationTimer);
    this.#confirmationTimer = setTimeout(() => {
      this.#confirmationTimer = undefined;
      if (this.#machine.status === 'connecting' && this.#pendingConnect &&
          this.#connectAttempt === sender) {
        this.#resetToIdle();
      }
    }, this.#connectTimeoutMs);
    return result;
  }

  #finishConnect(): void {
    if (this.#confirmationTimer !== undefined) clearTimeout(this.#confirmationTimer);
    this.#confirmationTimer = undefined;
    const pending = this.#pendingConnect;
    this.#pendingConnect = undefined;
    this.#connectReplyPublished = false;
    if (!pending) return;
    this.#activate(pending.relays, pending.chainId, pending.role);
  }

  #send(
    recipient: string,
    method: string,
    params?: unknown,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<ErcXResponse> {
    this.#touch();
    if (this.#requests.size >= ERC_X_MAX_PENDING) {
      return Promise.reject(new Error('ERC-X has too many pending requests'));
    }
    const id = this.#requests.nextId();
    const request: ErcXRequest = {
      id, method,
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
      ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
      ...(this.#paddingBytes === 0 ? {} : {
        padding: encodeBase64Url(randomBytes(this.#paddingBytes)),
      }),
    };
    const timeoutMs = timeoutOption(
      options.timeoutMs, this.#requestTimeoutMs, 'ERC-X request timeout',
    );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#requests.forget(id);
        this.#requests.markCompleted(id);
        reject(new Error(`ERC-X request timed out: ${method}`));
      }, timeoutMs);
      this.#requests.add(id, { resolve, reject, timer });
      this.#channel.send(recipient, JSON.stringify(request), this.#relays).catch((error) => {
        const pending = this.#requests.take(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pending.reject(error instanceof Error ? error : new Error('ERC-X send failed'));
      });
    });
  }

  #remote(): string {
    if (!this.#remotePubkey ||
        (this.#machine.status !== 'active' && this.#machine.status !== 'reconnecting')) {
      throw new Error('ERC-X session is not active');
    }
    return this.#remotePubkey;
  }

  #error(response: ErcXResponse): Error {
    if (!response.error) return new Error('ERC-X response failed');
    const error = new Error(response.error.message) as Error & { code?: number; data?: unknown };
    error.code = response.error.code;
    if (response.error.data !== undefined) error.data = response.error.data;
    return error;
  }

  #protocolError(): void {
    this.#debug?.({
      at: Date.now(), scope: 'ercx.session', action: 'protocol_error', level: 'warn',
    });
    this.#cleanup();
  }

  /**
   * A failed attempt must not reuse its transport key: stored responses addressed
   * to that key can otherwise replay into the next attempt. Rotation is optional
   * only for channels that do not implement it (for example test doubles).
   */
  #rotateTransportKey(): void {
    const rotation = this.#channel.createRotation?.();
    if (!rotation) return;
    rotation.apply();
    this.publicKey = rotation.publicKey;
    this.#machine.update({ localPubkey: this.publicKey });
  }

  #resetToIdle(): void {
    // A session closed while connecting stays terminal.
    if (this.#machine.status === 'closed') return;
    if (this.#confirmationTimer !== undefined) clearTimeout(this.#confirmationTimer);
    this.#confirmationTimer = undefined;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    if (this.#idleTimer !== undefined) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    this.#rotateTransportKey();
    this.#requests.rejectAll(new Error('ERC-X connect failed'));
    this.#requests.clear();
    this.#payloads.clear();
    this.#inviteSecret = undefined;
    this.#inviteExpiry = undefined;
    this.#earlyRequests = [];
    this.#remotePubkey = undefined;
    this.#remoteRole = undefined;
    this.#pendingConnect = undefined;
    this.#connectAttempt = undefined;
    this.#connectReplyPublished = false;
    this.#reconnect.clear(new Error('ERC-X reconnect failed'));
    this.#selection.clear();
    this.#relays = [...this.#localRelays];
    this.#channel.setRelays?.(this.#relays);
    this.#machine.toIdle({
      localRole: this.role, localPubkey: this.publicKey,
      relays: this.#relays, chainId: this.chainId,
      envelope: this.#envelope, retention: this.#retention,
    });
    this.#rejectActiveWaiters(new Error('ERC-X connect failed'));
  }

  #rejectActiveWaiters(error: Error): void {
    const waiters = this.#activeWaiters;
    this.#activeWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  #cleanup(): void {
    if (this.#confirmationTimer !== undefined) clearTimeout(this.#confirmationTimer);
    this.#confirmationTimer = undefined;
    this.#machine.toClosed();
    this.#closing = false;
    if (this.#idleTimer !== undefined) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#requests.rejectAll(new Error('ERC-X session is closed'));
    this.#rejectActiveWaiters(new Error('ERC-X session is closed'));
    this.#inviteSecret = undefined;
    this.#inviteExpiry = undefined;
    this.#earlyRequests = [];
    this.#pendingConnect = undefined;
    this.#connectAttempt = undefined;
    this.#connectReplyPublished = false;
    this.#reconnect.clear(new Error('ERC-X session is closed'));
    this.#selection.clear();
    this.#requests.clear();
    this.#payloads.clear();
  }
}

export function ercXUriForSession(session: ErcXSession, options: ErcXUriOptions): ErcXConnectorUri {
  return parseErcXConnectorUri(createErcXConnectorUri(options));
}
