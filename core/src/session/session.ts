import { hexToBytes } from '@noble/hashes/utils.js';
import type { DebugHandler } from '../common/debug.ts';
import { utf8Size } from '../common/util.ts';
import type { Channel, ReceiveMetadata } from '../transport/channel.ts';
import { decodeBase64Url, encodeBase64Url } from '../wire/base64url.ts';
import { createSecret } from '../wire/secret.ts';
import {
  MAX_BATCH,
  MAX_METHODS,
  MAX_PADDING_BYTES,
  OPTIONAL_CONTROL_METHODS,
  CONNECT_VERSION,
  PQ_FRAME_PREFIX,
  type ChainId,
  type Envelope,
  type SessionRequest,
  type SessionResponse,
  type Retention,
} from '../wire/types.ts';
import {
  isControlMethod,
  isHex64,
  isMethodName,
  isSessionMethod,
  parseResponse,
} from '../wire/validation.ts';
import {
  createConnectorUri,
  normalizeOrigin,
  normalizeRelays,
  parseConnectorUri,
  type UriOptions,
} from '../wire/uri.ts';
import {
  PQ_SUITES,
  createPqConnectOffer,
  decapsulatePq,
  deriveHybridDirectionalKeys,
  encapsulatePq,
  generatePqKeyPair,
  openPqFrame,
  pqKeyDigestHex,
  pqMerkleRootHex,
  sealPqFrame,
  selectPqSuite,
  verifyPqMerkleProofHex,
  type PqAcceptReply,
  type PqConnectOffer,
  type PqKeyPair,
  type PqSuite,
} from '../wire/pq.ts';

import type {
  Handler,
  PqPolicy,
  ProviderEvent,
  SessionOptions,
  SessionState,
  SessionConnectParams,
} from './types.ts';
import { RpcExchange } from '../rpc.ts';
import { sessionProfile, type ProfileName, type SessionProfile } from '../profiles.ts';
import { Inbound, type InboundHooks } from './inbound.ts';
import { Pairing } from './pairing.ts';
import { acceptConnectRequest } from './connect-responder.ts';
import { SessionControls } from '../methods/controls.ts';
import { Selection } from '../methods/selection.ts';
import {
  ReconnectCoordinator,
  reconnectProposal,
  reconnectResult,
} from './reconnect.ts';
import { SessionStateMachine } from './state.ts';
import { BATCH_EXCLUDED } from '../methods/registry.ts';
import { Chunks } from './chunk.ts';
import {
  DropRequest,
  ProtocolError,
  ReconnectSuperseded,
  emptyParams,
  timeoutOption,
  toError,
} from '../errors.ts';
import { asMethods, validateEnvelope } from '../wire/validation.ts';
import { DEFAULT_TIMEOUT, intersect, sameRelays } from './utils.ts';
import {
  assertCapabilityEcho,
  parseAcceptResult,
} from './handshake.ts';
import { MethodRegistry } from '../methods/registry.ts';
import { providerEvent } from '../methods/provider-event.ts';

export type { Handler, SessionOptions } from './types.ts';

/**
 * Pairwise session: URI pairing, directional admission, and JSON-RPC
 * dispatch over an `Channel`. Lifecycle is `idle -> connecting -> active`,
 * with `active <-> reconnecting` for key rotation and `closed` terminal. Pairing
 * transitions are attempt-scoped so a late publish cannot mutate a newer attempt.
 */
export class Session {
  publicKey: string;
  readonly role: string;
  readonly chainId: number;
  readonly profile: ProfileName;
  readonly #profile: SessionProfile;
  readonly #channel: Channel;
  readonly #localRelays: string[];
  readonly #origin: string | undefined;
  readonly #connectTimeoutMs: number;
  readonly #requestTimeoutMs: number;
  readonly #paddingBytes: number;
  readonly #idleTimeoutMs: number;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #closing = false;
  readonly #debug: DebugHandler | undefined;
  readonly #selection = new Selection();
  readonly #optionalControls: Set<string>;
  readonly #methods: MethodRegistry;
  readonly #rpc: RpcExchange;
  readonly #chunks: Chunks;
  #unsubscribe: (() => void) | undefined;
  readonly #machine: SessionStateMachine;
  /** Pairing-attempt state: invite secret, early buffer, waiters, deadline. */
  readonly #pairing: Pairing;
  #remotePubkey: string | undefined;
  #remoteRole: string | undefined;
  #relays: string[];
  #envelope: Envelope;
  #retention: Retention;
  readonly #pqPolicy: PqPolicy;
  readonly #localPqSuites: readonly PqSuite[];
  #pqSuite: PqSuite | undefined;
  #pqSuites: PqSuite[] | undefined;
  #pqInvitePairs: Map<PqSuite, PqKeyPair> | undefined;
  #pqInvitePair: PqKeyPair | undefined;
  #pqInviteSecret: string | undefined;
  #pqIsInviter = false;
  #pqSendKey: Uint8Array | undefined;
  #pqRecvKey: Uint8Array | undefined;
  #inbound: Inbound;
  readonly #controls: SessionControls;
  readonly #reconnect: ReconnectCoordinator;
  /** Inbound reconnect-confirmation ping id until its reply is published. */
  #confirmPingId: number | undefined;
  readonly #closeListeners = new Set<() => void>();

  constructor(options: SessionOptions) {
    if (!isHex64(options.publicKey) || !options.role ||
        utf8Size(options.role) > 128) {
      throw new Error('session options are invalid');
    }
    this.publicKey = options.publicKey;
    this.role = options.role;
    this.chainId = options.chainId ?? 1;
    if (!Number.isSafeInteger(this.chainId) || this.chainId < 1) {
      throw new Error('chain ID is invalid');
    }
    this.#profile = sessionProfile(options.profile);
    this.profile = this.#profile.name;
    const supportsChunk = Boolean(options.channel.prepareEvent &&
      options.channel.publishPrepared && options.channel.subscribeWithMetadata &&
      options.channel.subscribeOnWithMetadata && options.channel.canSend &&
      options.channel.ready);
    if (!supportsChunk) {
      throw new Error('connect=v1 requires a chunk-capable channel');
    }
    const configured = options.optionalControls ?? OPTIONAL_CONTROL_METHODS.filter((method) =>
      method !== 'session_chunk' && method !== 'session_chunk_ready' &&
      (method !== 'session_event' || this.#profile.providerEvents) &&
      (method !== 'session_reconnect' || options.channel.createRotation !== undefined));
    if (new Set(configured).size !== configured.length ||
        configured.some((method) =>
          !OPTIONAL_CONTROL_METHODS.includes(method) ||
          (method === 'session_event' && !this.#profile.providerEvents) ||
          (method === 'session_reconnect' && options.channel.createRotation === undefined) ||
          method === 'session_chunk' || method === 'session_chunk_ready')) {
      throw new Error('optional controls are invalid');
    }
    this.#optionalControls = new Set(configured);
    if (supportsChunk) {
      this.#optionalControls.add('session_chunk');
      this.#optionalControls.add('session_chunk_ready');
    }
    this.#methods = new MethodRegistry(this.#profile, this.#selection);
    this.#channel = options.channel;
    this.#localRelays = normalizeRelays(options.relays);
    this.#relays = [...this.#localRelays];
    this.#pairing = new Pairing(this.chainId);
    this.#origin = options.origin === undefined ? undefined : normalizeOrigin(options.origin);
    const applied = validateEnvelope(options.envelope ?? 'nip59', options.retention ?? 0);
    this.#envelope = applied.envelope;
    this.#retention = applied.retention;
    this.#pqPolicy = options.pqPolicy ?? 'preferred';
    this.#localPqSuites = options.pqSuites?.length ? [...options.pqSuites] : PQ_SUITES;
    if (this.#pqPolicy === 'required' && this.#envelope === 'nip44') {
      throw new Error('PQ requires the nip59 envelope');
    }
    this.#idleTimeoutMs = options.idleTimeoutMs ?? 0;
    if (!Number.isSafeInteger(this.#idleTimeoutMs) || this.#idleTimeoutMs < 0) {
      throw new Error('idle timeout is invalid');
    }
    this.#connectTimeoutMs = timeoutOption(
      options.connectTimeoutMs, DEFAULT_TIMEOUT, 'connect timeout',
    );
    this.#requestTimeoutMs = timeoutOption(
      options.requestTimeoutMs, DEFAULT_TIMEOUT, 'request timeout',
    );
    this.#paddingBytes = options.paddingBytes ?? 0;
    if (!Number.isSafeInteger(this.#paddingBytes) ||
        this.#paddingBytes < 0 || this.#paddingBytes > MAX_PADDING_BYTES) {
      throw new Error('padding byte count is invalid');
    }
    const pqChannel: Channel = {
      send: (recipient, payload, relays) =>
        this.#channel.send(recipient, this.#wrapOutbound(payload), relays),
      subscribe: (handler) => this.#channel.subscribe(handler),
      ...(this.#channel.subscribeOn
        ? { subscribeOn: (relays, handler) => this.#channel.subscribeOn!(relays, handler) }
        : {}),
      ...(this.#channel.setRelays
        ? { setRelays: (relays) => this.#channel.setRelays!(relays) }
        : {}),
      ...(this.#channel.ready
        ? { ready: () => this.#channel.ready!() }
        : {}),
      ...(this.#channel.setEnvelope
        ? { setEnvelope: (env, ret) => this.#channel.setEnvelope!(env, ret) }
        : {}),
      ...(this.#channel.createRotation
        ? { createRotation: () => this.#channel.createRotation!() }
        : {}),
      ...(this.#channel.canSend
        ? {
            canSend: (recipient, payload, relays) =>
              this.#channel.canSend!(recipient, this.#wrapOutbound(payload), relays),
          }
        : {}),
      ...(this.#channel.prepareEvent
        ? {
            prepareEvent: (recipient, payload, relays) =>
              this.#channel.prepareEvent!(recipient, this.#wrapOutbound(payload), relays),
          }
        : {}),
      ...(this.#channel.publishPrepared
        ? { publishPrepared: (prepared) => this.#channel.publishPrepared!(prepared) }
        : {}),
      ...(this.#channel.queryStored
        ? {
            queryStored: async (relays, ids, timeoutMs) => {
              const found = await this.#channel.queryStored!(relays, ids, timeoutMs);
              const out = [];
              for (const item of found) {
                const plaintext = this.#unwrapInbound(item.plaintext);
                if (plaintext !== undefined) out.push({ ...item, plaintext });
              }
              return out;
            },
          }
        : {}),
      ...(this.#channel.subscribeWithMetadata
        ? { subscribeWithMetadata: (handler) => this.#channel.subscribeWithMetadata!(handler) }
        : {}),
      ...(this.#channel.subscribeOnWithMetadata
        ? {
            subscribeOnWithMetadata: (relays, handler) =>
              this.#channel.subscribeOnWithMetadata!(relays, handler),
          }
        : {}),
    };
    this.#rpc = new RpcExchange({
      channel: pqChannel,
      relays: () => this.#relays,
      onTraffic: () => this.#touch(),
      requestTimeoutMs: this.#requestTimeoutMs,
      paddingBytes: this.#paddingBytes,
    });
    this.#debug = options.debug;
    this.#machine = new SessionStateMachine({
      localRole: this.role, localPubkey: this.publicKey,
      relays: this.#relays, chainId: this.chainId,
      envelope: this.#envelope, retention: this.#retention,
    });
    this.#reconnect = new ReconnectCoordinator(this.#machine);
    const inboundHooks: InboundHooks = {
      channel: pqChannel,
      rpc: this.#rpc,
      paddingBytes: this.#paddingBytes,
      status: () => this.#machine.status,
      remote: () => this.#remotePubkey,
      reconnectRemote: () => this.#reconnect.incoming?.newRemotePubkey,
      relays: () => this.#relays,
      allowConnecting: (sender, method) =>
        method === 'session_connect' ||
        (method === 'session_capabilities' && this.#pairing.pending !== undefined &&
          this.#pairing.replyPublished && this.#pairing.attempt === sender &&
          sender === this.#remotePubkey),
      bufferEarly: (sender, payload) => {
        this.#pairing.bufferEarly(sender, payload, this.#remotePubkey);
      },
      attempt: () => this.#pairing.attempt,
      invoke: (sender, request) => this.#invoke(sender, request),
      afterPublish: (request, response, attempt) =>
        this.#afterResponse(request, response, attempt),
      onPublishFailure: (request, attempt) => {
        this.#chunks.cancelResponse(request.id);
        if (request.method === 'session_connect' && attempt === this.#pairing.attempt) {
          this.#resetToIdle();
        } else if (request.method === 'session_ping' &&
            request.id === this.#confirmPingId) {
          // The peer will close on a missing confirmation; fail symmetric.
          this.#cleanup();
        } else if (request.method === 'session_close' &&
            this.#machine.status !== 'idle') {
          this.#cleanup();
        } else if (request.method === 'session_reconnect' &&
            this.#machine.status === 'reconnecting') {
          // An inbound reconnect reply whose publication failed never reached
          // the proposer; close symmetrically instead of waiting for timer.
          this.#cleanup();
        } else if (request.method === 'session_chunk_ready') {
          this.#chunks.cancelReady(request.id);
        }
      },
      onBurnedInvite: () => this.#resetToIdle(),
      onProtocolError: () => this.#protocolError(),
      onTraffic: () => this.#touch(),
    };
    this.#controls = new SessionControls({
      profile: this.#profile,
      optionalControls: this.#optionalControls,
      selection: this.#selection,
      methods: this.#methods,
      capabilities: () => this.capabilities(),
      onReconnect: (request) => this.#incomingReconnectRequest(request),
    });
    this.#chunks = new Chunks({
      channel: pqChannel,
      rpc: this.#rpc,
      enabled: () => this.#optionalControls.has('session_chunk') &&
        this.#optionalControls.has('session_chunk_ready'),
      remote: () => this.#remotePubkey,
      relays: () => this.#relays,
      hasInbound: (method) => this.#selection.hasInbound(method),
      hasOutbound: (method) => this.#selection.hasOutbound(method),
      paddingBytes: () => this.#paddingBytes,
      application: (request) => this.#controls.invoke(request),
    });
    inboundHooks.receiveChunk = (sender, payload, metadata) =>
      this.#chunks.receiveChunk(sender, payload, metadata);
    inboundHooks.receiveChunkResponse = (record) =>
      this.#chunks.receiveResponseHeader(record);
    this.#inbound = new Inbound(inboundHooks);
  }

  get state(): SessionState {
    const snapshot = this.#machine.snapshot;
    return this.#pqSuite === undefined ? snapshot : { ...snapshot, pqSuite: this.#pqSuite };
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

  onInboundSelect(listener: (methods: string[]) => void): () => void {
    return this.#selection.onInboundChange(listener);
  }

  onClose(listener: () => void): () => void {
    if (this.#machine.status === 'closed') return () => undefined;
    this.#closeListeners.add(listener);
    return () => { this.#closeListeners.delete(listener); };
  }

  handle(method: string, handler: Handler): void {
    if (!isMethodName(method) || isSessionMethod(method)) {
      throw new Error('method is reserved or invalid');
    }
    // Methods are advertised in Connect/Accept; refuse a registration that
    // could never fit the bound rather than producing an unusable invite later.
    // Re-registering an existing name stays legal.
    if (!this.#methods.has(method) && this.capabilities().length >= MAX_METHODS) {
      throw new Error('method limit reached');
    }
    this.#methods.handle(method, handler);
  }

  onEvent(handler: (event: ProviderEvent) => void): void {
    this.#methods.onEvent(handler);
  }

  capabilities(): string[] {
    return [...this.#methods.capabilities(), ...this.#optionalControls].sort();
  }

  async remoteCapabilities(): Promise<string[]> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    const response = await this.#send(this.#remote(), 'session_capabilities', {});
    if (response.error) throw this.#error(response);
    const methods = (response.result as { methods?: unknown })?.methods;
    return asMethods(methods);
  }

  async #awaitReadiness(relays: readonly string[] = this.#relays): Promise<string[]> {
    if (!this.#channel.ready) return [...relays];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#channel.ready(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('subscription readiness timed out')),
            this.#connectTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!this.#channel.admittedRelays) return [...relays];
    const admitted = new Set(this.#channel.admittedRelays(relays));
    const selected = relays.filter((relay) => admitted.has(relay));
    if (!selected.length) throw new Error('subscription readiness has no admitted relay');
    return selected;
  }

  /** Create an initiator URI and subscribe before exposing it. */
  async createInvite(options: Omit<UriOptions, 'role' | 'relays' | 'secret'>): Promise<string> {
    if (this.#machine.status !== 'idle' || this.#unsubscribe) {
      throw new Error('session is not idle');
    }
    if (options.scheme !== this.profile) {
      throw new Error('scheme does not match the session profile');
    }
    const secret = createSecret();
    this.#pairing.startInvite(secret, options.expiry);
    this.#machine.toConnecting();
    try {
      this.#channel.setRelays?.(this.#localRelays);
      this.#applyEnvelope(options.envelope, options.retention);
      this.#subscribe();
      const advertisedRelays = await this.#awaitReadiness(this.#localRelays);
      if (this.#pqPolicy === 'off' && options.pq?.length) {
        throw new Error('PQ is disabled by session policy');
      }
      const effectivePq = options.pq?.length
        ? [...options.pq]
        : this.#pqPolicy === 'required'
          ? (['ml-kem-768'] as PqSuite[])
          : undefined;
      this.#pqIsInviter = true;
      this.#pqInviteSecret = secret;
      let pqDigest = options.pqDigest;
      if (effectivePq?.length) {
        if (this.#envelope === 'nip44') throw new Error('PQ requires the nip59 envelope');
        const pairs = new Map<PqSuite, PqKeyPair>();
        const leaves: string[] = [];
        for (const suite of effectivePq) {
          const pair = generatePqKeyPair(suite);
          pairs.set(suite, pair);
          leaves.push(pqKeyDigestHex(suite, pair.publicKey));
        }
        this.#pqInvitePairs = pairs;
        this.#pqInvitePair = pairs.get(effectivePq[0]!);
        this.#pqSuites = effectivePq;
        this.#pqSuite = effectivePq[0]!;
        if (pqDigest === undefined && options.pqk === undefined) {
          pqDigest = pqMerkleRootHex(leaves);
        }
      } else {
        this.#pqInvitePairs = undefined;
        this.#pqInvitePair = undefined;
        this.#pqSuites = undefined;
        this.#pqSuite = undefined;
      }
      const uri = createConnectorUri({
        ...options,
        ...(effectivePq === undefined ? {} : { pq: effectivePq }),
        ...(pqDigest === undefined ? {} : { pqDigest }),
        role: this.role,
        relays: advertisedRelays,
        secret,
        envelope: this.#envelope,
        retention: this.#retention,
        ...(options.authority === this.publicKey
          ? {}
          : { pubkey: this.publicKey }),
      });
      this.#pairing.connectChainId = parseConnectorUri(uri).chainId;
      if (options.expiry !== undefined && options.expiry * 1000 <= Date.now()) {
        throw new Error('invitation has expired');
      }
      // An unanswered invite is bounded even without a waiter; a valid claim
      // clears and rearms this timer for publication/confirmation.
      const deadlineMs = Math.max(1, Math.min(
        this.#connectTimeoutMs,
        options.expiry === undefined
          ? this.#connectTimeoutMs
          : options.expiry * 1000 - Date.now(),
      ));
      this.#pairing.armInvite(secret, deadlineMs, () => {
        if (this.#machine.status === 'connecting') this.#resetToIdle();
      });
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
  async accept(uri: string, options: { origin?: string } = {}): Promise<SessionState> {
    if (this.#machine.status !== 'idle' || this.#unsubscribe) {
      throw new Error('session is not idle');
    }
    const parsed = parseConnectorUri(uri);
    if (parsed.scheme !== this.profile) {
      throw new Error('scheme does not match the session profile');
    }
    if (parsed.expiry !== undefined && parsed.expiry <= Math.floor(Date.now() / 1000)) {
      throw new Error('invitation has expired');
    }
    // Intersect before binding remote fields so a failed accept leaves no
    // stale remote binding on the still-idle session.
    const relays = intersect(this.#localRelays, parsed.relays);
    this.#pqSuite = parsed.pq?.length ? selectPqSuite(parsed.pq) : undefined;
    this.#remotePubkey = parsed.pubkey ?? parsed.authority;
    this.#remoteRole = parsed.role;
    this.#relays = relays;
    this.#machine.toConnecting({
      remoteRole: this.#remoteRole,
      remotePubkey: this.#remotePubkey,
      ...(parsed.origin === undefined ? {} : { remoteOrigin: parsed.origin }),
      relays: this.#relays,
      chainId: parsed.chainId,
      envelope: parsed.envelope,
      retention: parsed.retention,
    });
    this.#pqIsInviter = false;
    try {
      this.#channel.setRelays?.(this.#relays);
      this.#applyEnvelope(parsed.envelope, parsed.retention);
      this.#subscribe();
      const admittedRelays = await this.#awaitReadiness(relays);
      if (this.#pqPolicy === 'required' && !parsed.pq?.length) {
        throw new Error('invitation does not offer PQ');
      }
      let selectedPqSuite: PqSuite | undefined;
      if (parsed.pq?.length && this.#pqPolicy !== 'off') {
        if (!parsed.pqDigest) {
          throw new Error('hybrid PQ invitation is missing 64-byte key commitment');
        }
        selectedPqSuite = selectPqSuite(parsed.pq, this.#localPqSuites);
      }
      const params: SessionConnectParams = {
        version: CONNECT_VERSION, role: this.role, secret: parsed.secret,
        envelope: this.#envelope,
        retention: this.#retention,
        relays: admittedRelays,
        methods: this.#advertisedMethods(),
        ...(selectedPqSuite ? { pq: { suite: selectedPqSuite } } : {}),
        ...(options.origin ?? this.#origin
          ? { origin: normalizeOrigin((options.origin ?? this.#origin)!) }
          : {}),
      };
      const response = await this.#send(parsed.pubkey ?? parsed.authority, 'session_connect', params);
      if (response.error) throw this.#error(response);
      const accepted = parseAcceptResult(response.result, {
        profile: this.#profile, role: parsed.role, envelope: this.#envelope,
        retention: this.#retention, relays: this.#relays,
      });
      let confirmParams: Record<string, unknown> = {};
      if (accepted.pq) {
        if (!selectedPqSuite || !parsed.pqDigest || !('ek' in accepted.pq) ||
            accepted.pq.suite !== selectedPqSuite) {
          throw new Error('connect pq suite mismatch');
        }
        const ekBytes = decodeBase64Url(accepted.pq.ek);
        if (!verifyPqMerkleProofHex(
          parsed.pq ?? [selectedPqSuite],
          selectedPqSuite,
          ekBytes,
          accepted.pq.proof,
          parsed.pqDigest,
        )) {
          throw new Error('inviter PQ key does not match URI commitment');
        }
        const { cipherText, sharedSecret } = encapsulatePq(selectedPqSuite, ekBytes);
        const ctB64 = encodeBase64Url(cipherText);
        const secretBytes = hexToBytes(parsed.secret);
        const transcript = new TextEncoder().encode(
          `connect=v1|pq|${selectedPqSuite}|${this.#remotePubkey}|${this.publicKey}|${accepted.pq.ek}|${ctB64}`,
        );
        try {
          const keys = deriveHybridDirectionalKeys({
            suite: selectedPqSuite,
            classicalSecret: secretBytes,
            pqSecret: sharedSecret,
            transcript,
          });
          this.#pqSendKey = keys.responderToInviter;
          this.#pqRecvKey = keys.inviterToResponder;
          this.#pqSuite = selectedPqSuite;
        } finally {
          secretBytes.fill(0);
          sharedSecret.fill(0);
        }
        confirmParams = { pq: { suite: selectedPqSuite, ct: ctB64 } };
      } else {
        if (this.#pqPolicy === 'required') {
          throw new Error('peer did not accept PQ');
        }
        this.#pqSuite = undefined;
      }
      const acceptedRelays = accepted.relays;
      this.#relays = acceptedRelays;
      this.#channel.setRelays?.(acceptedRelays);
      await this.#awaitReadiness(acceptedRelays);
      // The inviter stays pending until it has replied to this confirmation
      // with the same advertised methods it accepted. Do not dispatch
      // application work merely because the connect reply arrived.
      const confirmation = await this.#send(this.#remotePubkey!, 'session_capabilities', confirmParams, {
        timeoutMs: Math.min(this.#connectTimeoutMs, 5_000),
      });
      if (confirmation.error) throw new Error('connect confirmation failed');
      assertCapabilityEcho(confirmation.result, accepted.methods!);
      this.#activate(acceptedRelays, parsed.chainId, parsed.role);
      return this.state;
    } catch (error) {
      this.#resetToIdle();
      throw error;
    }
  }

  async waitForSession(timeoutMs = this.#connectTimeoutMs): Promise<SessionState> {
    timeoutMs = timeoutOption(timeoutMs, this.#connectTimeoutMs, 'session timeout');
    if (this.#machine.status === 'active') return this.state;
    if (this.#machine.status === 'closed') throw new Error('session is closed');
    return this.#pairing.wait(timeoutMs, () => this.#resetToIdle());
  }

  async select(methods: string[]): Promise<string[]> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    // Chunk controls travel with application method selection; they are
    // transport capabilities, not configurable optional controls.
    const offered = this.#optionalControls.has('session_chunk')
      ? [...new Set([...methods, 'session_chunk', 'session_chunk_ready'])].sort()
      : methods;
    if (offered.length > MAX_METHODS) throw new Error('selection exceeds method limit');
    const response = await this.#send(this.#remote(), 'session_select', { methods: offered });
    if (response.error) throw this.#error(response);
    const reply = (response.result as { methods?: unknown } | undefined)?.methods;
    if (!Array.isArray(reply) ||
        !reply.includes('session_chunk') ||
        !reply.includes('session_chunk_ready')) {
      throw new Error('selection response is missing chunk controls');
    }
    return this.#selection.selectOutgoing(reply, offered);
  }

  async request(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    if (isSessionMethod(method) || !this.#selection.hasOutbound(method)) {
      throw new Error(`method is not selected: ${method}`);
    }
    const response = await this.#send(this.#remote(), method, params, options);
    if (response.error) throw this.#error(response);
    return response.result;
  }

  /**
   * Explicit draft `session_chunk` request path. The peer must have selected
   * the same controls in the matching directions; do not switch to an
   * implicit single-event request.
   */
  async requestChunked(
    method: string,
    params?: readonly unknown[] | Record<string, unknown>,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.#machine.status !== 'active' || isSessionMethod(method) ||
        !this.#selection.hasOutbound(method)) {
      throw new Error('method is not selected: ' + method);
    }
    if (!this.#chunks.canSendRequest()) {
      throw new Error('chunk methods are not selected');
    }
    const response = await this.#chunks.sendRequest(method, params, options);
    if (response.error) throw this.#error(response);
    return response.result;
  }

  async reconnect(options: { relays?: string[] } = {}): Promise<SessionState> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    if (!this.#selection.hasOutbound('session_reconnect')) {
      throw new Error('method is not selected: session_reconnect');
    }
    if (this.#rpc.requests.size || this.#inbound.inflight || this.#chunks.busy) {
      const busy = new Error('reconnect is busy') as Error & { code?: number };
      busy.code = -32002;
      throw busy;
    }
    const rotation = this.#channel.createRotation?.();
    if (!rotation) throw new Error('channel does not support key rotation');
    const relays = options.relays === undefined ? undefined : normalizeRelays(options.relays);
    const pqSuite = this.#pqSuite;
    const pqOffer = pqSuite && this.#pqSendKey && this.#pqRecvKey
      ? createPqConnectOffer(pqSuite)
      : undefined;
    try {
      const proposed = await this.#proposeReconnect(rotation.publicKey, relays, pqOffer?.offer);
      if (proposed.kind === 'superseded') return await this.#reconnect.wait();
      const response = proposed.response;
      if (response.error) throw this.#error(response);
      let nextRelays: string[];
      let nextPqSendKey: Uint8Array | undefined;
      let nextPqRecvKey: Uint8Array | undefined;
      try {
        const parsed = reconnectResult(
          response.result,
          relays ?? this.#relays,
          this.#localRelays,
          pqOffer ? pqSuite : undefined,
        );
        nextRelays = parsed.relays;
        if (pqOffer && pqSuite && parsed.pq && this.#pqSendKey && this.#pqRecvKey) {
          const ctBytes = decodeBase64Url(parsed.pq.ct);
          const sharedSecret = decapsulatePq(pqSuite, ctBytes, pqOffer.secretKey);
          const prevI2R = this.#pqIsInviter ? this.#pqSendKey : this.#pqRecvKey;
          const prevR2I = this.#pqIsInviter ? this.#pqRecvKey : this.#pqSendKey;
          const transcript = new TextEncoder().encode(
            `connect=v1|pq-reconnect|${pqSuite}|${rotation.publicKey}|${pqOffer.offer.ek}|${parsed.pq.ct}`,
          );
          try {
            const keys = deriveHybridDirectionalKeys({
              suite: pqSuite,
              classicalSecret: prevI2R,
              pqSecret: sharedSecret,
              salt: prevR2I,
              transcript,
            });
            nextPqSendKey = this.#pqIsInviter ? keys.inviterToResponder : keys.responderToInviter;
            nextPqRecvKey = this.#pqIsInviter ? keys.responderToInviter : keys.inviterToResponder;
          } finally {
            sharedSecret.fill(0);
          }
        }
      } catch {
        this.#cleanup();
        throw new Error('reconnect result is invalid');
      }
      return await this.#applyReconnect(rotation, nextRelays, nextPqSendKey, nextPqRecvKey);
    } finally {
      pqOffer?.secretKey.fill(0);
    }
  }

  async #proposeReconnect(
    pubkey: string,
    relays: string[] | undefined,
    pq?: PqConnectOffer,
  ): Promise<{ kind: 'response'; response: SessionResponse } | { kind: 'superseded' }> {
    const outgoing = this.#reconnect.beginOutgoing();
    try {
      const response = await Promise.race([
        this.#send(this.#remote(), 'session_reconnect', {
          pubkey,
          ...(relays === undefined ? {} : { relays }),
          ...(pq === undefined ? {} : { pq }),
        }),
        new Promise<never>((_, reject) => {
          outgoing.cancel = () => reject(new ReconnectSuperseded());
        }),
      ]);
      return { kind: 'response', response };
    } catch (error) {
      if (error instanceof ReconnectSuperseded) return { kind: 'superseded' };
      // A failed reconnect may leave the peer's incoming plan to expire on its
      // own bounded timer; the resulting asymmetry resolves at that deadline.
      throw error;
    } finally {
      this.#reconnect.clearOutgoing(outgoing);
    }
  }

  async #applyReconnect(
    rotation: { publicKey: string; apply(): void },
    nextRelays: string[],
    nextPqSendKey?: Uint8Array,
    nextPqRecvKey?: Uint8Array,
  ): Promise<SessionState> {
    let overlap: (() => void) | undefined;
    try {
      rotation.apply();
      this.publicKey = rotation.publicKey;
      if (nextPqSendKey !== undefined && nextPqRecvKey !== undefined) {
        this.#pqSendKey?.fill(0);
        this.#pqRecvKey?.fill(0);
        this.#pqSendKey = nextPqSendKey;
        this.#pqRecvKey = nextPqRecvKey;
      }
      this.#chunks.clear();
      overlap = this.#subscribeExtra(nextRelays);
      this.#relays = nextRelays;
      this.#machine.beginOutgoingReconnect(this.publicKey, this.#relays);
      const admittedRelays = await this.#awaitReadiness(nextRelays);
      if (admittedRelays.length !== nextRelays.length) {
        nextRelays = admittedRelays;
        this.#relays = nextRelays;
        this.#machine.update({ relays: nextRelays });
      }
      const confirmation = await this.#send(this.#remote(), 'session_ping', {}, { timeoutMs: 5_000 });
      if (confirmation.error || confirmation.result !== true) {
        throw new Error('reconnect confirmation failed');
      }
      const oldUnsubscribe = this.#unsubscribe;
      this.#unsubscribe = overlap;
      try { oldUnsubscribe?.(); } catch { /* channel cleanup is best-effort */ }
      this.#channel.setRelays?.(this.#relays);
      this.#machine.finishReconnecting({ remotePubkey: this.#remotePubkey!, relays: this.#relays });
      this.#pairing.resolveWaiters(this.state);
      this.#touch();
      return this.state;
    } catch (error) {
      try { overlap?.(); } catch { /* channel cleanup is best-effort */ }
      this.#cleanup();
      throw error;
    }
  }

  async ping(): Promise<void> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    const response = await this.#send(this.#remote(), 'session_ping', {});
    if (response.error || response.result !== true) throw new Error('ping failed');
  }

  async emit(event: ProviderEvent): Promise<void> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    if (!this.#profile.providerEvents) throw new Error('events require the EVM profile');
    if (!this.#selection.hasOutbound('session_event')) {
      throw new Error('method is not selected: session_event');
    }
    const response = await this.#send(this.#remote(), 'session_event', providerEvent(event));
    if (response.error || response.result !== true) throw new Error('event failed');
  }

  async batch(
    requests: SessionRequest[],
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<SessionResponse[]> {
    if (this.#machine.status !== 'active') throw new Error('session is not active');
    if (!this.#selection.hasOutbound('session_batch')) {
      throw new Error('method is not selected: session_batch');
    }
    if (requests.length < 1 || requests.length > MAX_BATCH) {
      throw new Error('batch is invalid');
    }
    const ids = new Set<number>();
    for (const request of requests) {
      if (ids.has(request.id) || isSessionMethod(request.method) ||
          BATCH_EXCLUDED.has(request.method) || !this.#selection.hasOutbound(request.method)) {
        throw new Error('batch item is invalid');
      }
      ids.add(request.id);
    }
    const response = await this.#send(this.#remote(), 'session_batch', { requests }, options);
    if (response.error) throw this.#error(response);
    const results = (response.result as { results?: unknown })?.results;
    if (!Array.isArray(results) || results.length !== requests.length) {
      throw new Error('batch result is invalid');
    }
    return Promise.all(results.map((item) => Promise.resolve(parseResponse(item))));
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

  /** Local advertisement for Connect/Accept: canonical, sorted, and bounded. */
  #advertisedMethods(): string[] {
    return asMethods(this.capabilities());
  }

  #activate(relays: string[], chainId: number, remoteRole: string): void {
    let sessionRelays: string[];
    try { sessionRelays = normalizeRelays(relays); } catch { throw new Error('relays are invalid'); }
    this.#relays = intersect(this.#localRelays, sessionRelays);
    this.#channel.setRelays?.(this.#relays);
    this.#remoteRole = remoteRole;
    this.#machine.toActive({
      remotePubkey: this.#remotePubkey!, remoteRole, relays: this.#relays, chainId,
    });
    const early = this.#pairing.activate(this.state);
    this.#touch();
    // Requests pipelined by the bound peer while connecting replay in order.
    let chain: Promise<void> = Promise.resolve();
    for (const item of early) {
      chain = chain.then(() => this.#inbound.receive(item.sender, item.payload)).catch(() => undefined);
    }
  }

  #subscribe(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.#subscribeExtra();
  }

  #applyEnvelope(envelope?: Envelope, retention?: Retention): void {
    const { envelope: nextEnvelope, retention: nextRetention } = validateEnvelope(
      envelope ?? this.#envelope,
      retention ?? (this.#envelope === 'nip59' ? this.#retention : 0),
    );
    if (this.#channel.setEnvelope) this.#channel.setEnvelope(nextEnvelope, nextRetention);
    else if (nextEnvelope !== 'nip59' || nextRetention !== 0) {
      throw new Error('envelope is not supported');
    }
    this.#envelope = nextEnvelope;
    this.#retention = nextRetention;
    this.#machine.update({ envelope: nextEnvelope, retention: nextRetention });
  }

  #wrapOutbound(plaintext: string): string {
    const status = this.#machine.status;
    if ((status !== 'active' && status !== 'reconnecting') || !this.#pqSendKey) {
      return plaintext;
    }
    const sealed = sealPqFrame(this.#pqSendKey, new TextEncoder().encode(plaintext));
    return `${PQ_FRAME_PREFIX}${encodeBase64Url(sealed)}`;
  }

  #unwrapInbound(payload: string): string | undefined {
    const status = this.#machine.status;
    if (payload.startsWith(PQ_FRAME_PREFIX)) {
      if (!this.#pqRecvKey) return undefined;
      let frame: Uint8Array;
      try {
        frame = decodeBase64Url(payload.slice(PQ_FRAME_PREFIX.length));
      } catch {
        return undefined;
      }
      const pendingKey = status === 'reconnecting' ? this.#reconnect.incoming?.nextPqRecvKey : undefined;
      if (pendingKey) {
        try {
          return new TextDecoder().decode(openPqFrame(pendingKey, frame));
        } catch {
          // Fall through to current key (e.g. session_close sent under the previous epoch key).
        }
      }
      try {
        return new TextDecoder().decode(openPqFrame(this.#pqRecvKey, frame));
      } catch {
        return undefined;
      }
    }
    if ((status === 'active' || status === 'reconnecting') && this.#pqRecvKey) {
      return undefined;
    }
    return payload;
  }

  #subscribeExtra(relays: string[] = this.#relays): () => void {
    const handler = (sender: string, payload: string, metadata?: ReceiveMetadata) => {
      const unwrapped = this.#unwrapInbound(payload);
      if (unwrapped === undefined) return;
      void this.#inbound.receive(sender, unwrapped, metadata).catch(() => undefined);
    };
    if (sameRelays(relays, this.#relays)) return this.#channel.subscribeWithMetadata!(handler);
    return this.#channel.subscribeOnWithMetadata!(relays, handler);
  }

  /** Post-publish handshake transitions; attempt-scoped to the capture above. */
  #afterResponse(request: SessionRequest, response: SessionResponse, attempt: string | undefined): void {
    if (request.method === 'session_ping' && request.id === this.#confirmPingId) {
      this.#confirmPingId = undefined;
    }
    if (request.method === 'session_chunk_ready') {
      if (!response.error && response.result === true) this.#chunks.afterReady(request.id);
      else this.#chunks.cancelReady(request.id);
    }
    const publication = this.#pairing.afterPublished(request, response, attempt);
    if (publication?.kind === 'activate') {
      this.#activate(publication.pending.relays, publication.pending.chainId,
        publication.pending.role);
      return;
    }
    // A relay can deliver the Accept before it acknowledges the publish.
    // Process only the early confirmation now; application work stays queued.
    if (publication?.kind === 'confirm') {
      for (const item of publication.early) {
        void this.#inbound.receive(item.sender, item.payload).catch(() => undefined);
      }
      return;
    }
    if (request.method === 'session_close' && !response.error &&
        this.#machine.status !== 'idle') {
      this.#cleanup();
    }
  }

  async #invoke(sender: string, request: SessionRequest): Promise<SessionResponse> {
    try {
      if (this.#machine.status === 'connecting' && this.#pairing.pending &&
          this.#pairing.replyPublished && request.method === 'session_capabilities' &&
          sender === this.#remotePubkey) {
        if (this.#pqInvitePair && this.#pqSuite && this.#pqInviteSecret) {
          const raw = request.params as { pq?: Partial<PqAcceptReply> } | undefined;
          const pq = raw && typeof raw === 'object' && !Array.isArray(raw) &&
            Object.keys(raw).every((k) => k === 'pq') ? raw.pq : undefined;
          if (!pq || typeof pq !== 'object' || Array.isArray(pq) ||
              Object.keys(pq).some((k) => k !== 'suite' && k !== 'ct') ||
              pq.suite !== this.#pqSuite || typeof pq.ct !== 'string' || !pq.ct) {
            throw new ProtocolError('pq confirmation is invalid');
          }
          const ctBytes = decodeBase64Url(pq.ct);
          const ekB64 = encodeBase64Url(this.#pqInvitePair.publicKey);
          const sharedSecret = decapsulatePq(this.#pqSuite, ctBytes, this.#pqInvitePair.secretKey);
          const secretBytes = hexToBytes(this.#pqInviteSecret);
          const transcript = new TextEncoder().encode(
            `connect=v1|pq|${this.#pqSuite}|${this.publicKey}|${sender}|${ekB64}|${pq.ct}`,
          );
          try {
            const keys = deriveHybridDirectionalKeys({
              suite: this.#pqSuite,
              classicalSecret: secretBytes,
              pqSecret: sharedSecret,
              transcript,
            });
            this.#pqSendKey = keys.inviterToResponder;
            this.#pqRecvKey = keys.responderToInviter;
          } finally {
            secretBytes.fill(0);
            sharedSecret.fill(0);
            this.#pqInvitePair.secretKey.fill(0);
            this.#pqInvitePair = undefined;
            this.#pqInviteSecret = undefined;
          }
        } else {
          emptyParams(request.params);
        }
        return { id: request.id, result: { methods: this.#pairing.pending.methods ?? [] } };
      }
      if (request.method === 'session_connect') {
        if (this.#machine.status !== 'connecting') throw new ProtocolError('connect is not expected');
        const result = await acceptConnectRequest({
          pairing: this.#pairing,
          status: this.#machine.status,
          localRelays: this.#localRelays,
          role: this.role,
          envelope: this.#envelope,
          retention: this.#retention,
          profile: this.#profile,
          connectTimeoutMs: this.#connectTimeoutMs,
          channel: this.#channel,
          pqPolicy: this.#pqPolicy,
          ...(this.#pqSuites === undefined ? {} : { pqSuites: this.#pqSuites }),
          ...(this.#pqInvitePairs === undefined ? {} : { pqInvitePairs: this.#pqInvitePairs }),
          selectPqInvite: (chosen) => {
            if (!this.#pqInvitePairs) return;
            for (const [suite, pair] of this.#pqInvitePairs) {
              if (suite !== chosen) pair.secretKey.fill(0);
            }
            this.#pqInvitePair = this.#pqInvitePairs.get(chosen);
            this.#pqInvitePairs = undefined;
            this.#pqSuite = chosen;
          },
          clearPqInvite: () => {
            if (this.#pqInvitePairs) {
              for (const pair of this.#pqInvitePairs.values()) pair.secretKey.fill(0);
              this.#pqInvitePairs = undefined;
            }
            this.#pqInvitePair?.secretKey.fill(0);
            this.#pqInvitePair = undefined;
            this.#pqInviteSecret = undefined;
            this.#pqSuite = undefined;
            this.#pqSuites = undefined;
          },
          methods: () => this.#advertisedMethods(),
          setRemote: (remote, remoteRole) => {
            this.#remotePubkey = remote;
            this.#remoteRole = remoteRole;
          },
          updateOrigin: (origin) => this.#machine.update({ remoteOrigin: origin }),
          setRelays: (relays) => {
            this.#relays = relays;
            this.#channel.setRelays?.(relays);
          },
          resetToIdle: () => this.#resetToIdle(),
        }, sender, request);
        // Record the accepted connect so a stored copy replayed after
        // activation is dropped instead of closing the live session.
        this.#rpc.requests.markReceived(sender, request.id);
        return { id: request.id, result };
      }
      const reconnecting = await this.#reconnectingInvoke(sender, request);
      if (reconnecting) return reconnecting;
      if (this.#machine.status !== 'active') throw new Error('session is not active');
      if (sender !== this.#remotePubkey) throw new Error('sender is not bound');
      return await this.#activeInvoke(request);
    } catch (error) {
      if (error instanceof ProtocolError || error instanceof DropRequest) throw error;
      return { id: request.id, error: toError(error) };
    }
  }

  async #reconnectingInvoke(
    sender: string,
    request: SessionRequest,
  ): Promise<SessionResponse | undefined> {
    const incoming = this.#reconnect.incoming;
    if (this.#machine.status !== 'reconnecting' || !incoming) return undefined;
    if (request.method === 'session_ping' && sender === incoming.newRemotePubkey) {
      emptyParams(request.params);
      const next = this.#reconnect.takeIncoming()!;
      this.#remotePubkey = next.newRemotePubkey;
      this.#relays = next.relays;
      if (next.nextPqSendKey !== undefined && next.nextPqRecvKey !== undefined) {
        this.#pqSendKey?.fill(0);
        this.#pqRecvKey?.fill(0);
        this.#pqSendKey = next.nextPqSendKey;
        this.#pqRecvKey = next.nextPqRecvKey;
      }
      this.#chunks.clear();
      if (next.overlap) {
        const oldUnsubscribe = this.#unsubscribe;
        this.#unsubscribe = next.overlap;
        try { oldUnsubscribe?.(); } catch { /* channel cleanup is best-effort */ }
      }
      this.#channel.setRelays?.(this.#relays);
      this.#machine.finishReconnecting({
        remotePubkey: this.#remotePubkey!, relays: this.#relays,
      });
      this.#pairing.resolveWaiters(this.state);
      this.#touch();
      this.#reconnect.settle();
      // Confirmation completes only after this reply is published.
      this.#confirmPingId = request.id;
      return { id: request.id, result: true };
    }
    if (request.method === 'session_close' && sender === this.#remotePubkey) {
      return { id: request.id, result: true };
    }
    if (request.method === 'session_reconnect') {
      if (this.#rpc.requests.size > (this.#reconnect.outgoing ? 1 : 0) ||
          this.#inbound.inflight || this.#chunks.busy) {
        const busy = new Error('reconnect is busy') as Error & { code?: number };
        busy.code = -32002;
        throw busy;
      }
      throw new ProtocolError('reconnect is not expected');
    }
    throw new ProtocolError('request is invalid during reconnect');
  }

  async #activeInvoke(request: SessionRequest): Promise<SessionResponse> {
    if (request.method === 'session_chunk') {
      const response = await this.#chunks.receiveRequest(request);
      return await this.#chunks.maybeChunkResponse(request, response);
    }
    if (request.method === 'session_chunk_ready') return this.#chunks.handleReady(request);
    return await this.#chunks.maybeChunkResponse(
      request, await this.#controls.invoke(request));
  }

  /** Incoming `session_reconnect` on a bound active session. */
  #incomingReconnectRequest(request: SessionRequest): SessionResponse {
    const outgoing = this.#reconnect.outgoing;
    // A busy refusal must not cancel the outgoing reconnect: the -32002 reply
    // leaves our own proposal alive to finish instead of parking its waiters.
    if (this.#rpc.requests.size > (outgoing ? 1 : 0) || this.#inbound.inflight ||
        this.#chunks.busy) {
      const busy = new Error('reconnect is busy') as Error & { code?: number };
      busy.code = -32002;
      throw busy;
    }
    if (outgoing && this.#remotePubkey && this.publicKey < this.#remotePubkey) {
      const busy = new Error('reconnect is busy') as Error & { code?: number };
      busy.code = -32002;
      throw busy;
    }
    // Validate and stage the incoming plan before cancelling our own proposal:
    // an invalid or unsatisfiable proposal must not strand the outgoing
    // reconnect waiting for an incoming plan that never starts.
    const activePqSuite = this.#pqSendKey && this.#pqRecvKey ? this.#pqSuite : undefined;
    const { pubkey, relays, pq } = reconnectProposal(
      request.params,
      this.#relays,
      this.#localRelays,
      activePqSuite,
    );
    let pqReply: PqAcceptReply | undefined;
    let nextPqSendKey: Uint8Array | undefined;
    let nextPqRecvKey: Uint8Array | undefined;
    if (pq && activePqSuite && this.#pqSendKey && this.#pqRecvKey) {
      try {
        const ekBytes = decodeBase64Url(pq.ek);
        const { cipherText, sharedSecret } = encapsulatePq(activePqSuite, ekBytes);
        const ctB64 = encodeBase64Url(cipherText);
        const prevI2R = this.#pqIsInviter ? this.#pqSendKey : this.#pqRecvKey;
        const prevR2I = this.#pqIsInviter ? this.#pqRecvKey : this.#pqSendKey;
        const transcript = new TextEncoder().encode(
          `connect=v1|pq-reconnect|${activePqSuite}|${pubkey}|${pq.ek}|${ctB64}`,
        );
        try {
          const keys = deriveHybridDirectionalKeys({
            suite: activePqSuite,
            classicalSecret: prevI2R,
            pqSecret: sharedSecret,
            salt: prevR2I,
            transcript,
          });
          nextPqSendKey = this.#pqIsInviter ? keys.inviterToResponder : keys.responderToInviter;
          nextPqRecvKey = this.#pqIsInviter ? keys.responderToInviter : keys.inviterToResponder;
        } finally {
          sharedSecret.fill(0);
        }
        pqReply = { suite: activePqSuite, ct: ctB64 };
      } catch {
        throw new ProtocolError('reconnect pq offer is invalid');
      }
    }
    const overlap = sameRelays(relays, this.#relays)
      ? undefined
      : this.#subscribeExtra(relays);
    // Precedence lost: park the outgoing reconnect behind the incoming plan.
    outgoing?.cancel?.();
    this.#reconnect.beginIncoming(
      {
        newRemotePubkey: pubkey,
        relays,
        ...(overlap ? { overlap } : {}),
        ...(nextPqSendKey && nextPqRecvKey ? { nextPqSendKey, nextPqRecvKey } : {}),
      },
      Math.min(this.#connectTimeoutMs, 5_000),
      () => { if (this.#machine.status === 'reconnecting') this.#cleanup(); },
    );
    this.#machine.beginIncomingReconnect();
    return { id: request.id, result: { relays, ...(pqReply === undefined ? {} : { pq: pqReply }) } };
  }

  #send(
    recipient: string,
    method: string,
    params?: unknown,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<SessionResponse> {
    return this.#rpc.send(recipient, method, params, options);
  }

  #remote(): string {
    if (!this.#remotePubkey ||
        (this.#machine.status !== 'active' && this.#machine.status !== 'reconnecting')) {
      throw new Error('session is not active');
    }
    return this.#remotePubkey;
  }

  #error(response: SessionResponse): Error {
    if (!response.error) return new Error('response failed');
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
    this.#pairing.clearTimer();
    try { this.#unsubscribe?.(); } catch { /* channel cleanup is best-effort */ }
    this.#unsubscribe = undefined;
    if (this.#idleTimer !== undefined) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    this.#rotateTransportKey();
    this.#rpc.requests.rejectAll(new Error('connect failed'));
    this.#rpc.requests.clear();
    this.#chunks.clear();
    this.#pairing.clear();
    this.#remotePubkey = undefined;
    this.#remoteRole = undefined;
    this.#pqSuite = undefined;
    this.#pqSuites = undefined;
    if (this.#pqInvitePairs) {
      for (const pair of this.#pqInvitePairs.values()) pair.secretKey.fill(0);
      this.#pqInvitePairs = undefined;
    }
    this.#pqInvitePair?.secretKey.fill(0);
    this.#pqInvitePair = undefined;
    this.#pqInviteSecret = undefined;
    this.#pqSendKey?.fill(0);
    this.#pqRecvKey?.fill(0);
    this.#pqSendKey = undefined;
    this.#pqRecvKey = undefined;
    this.#reconnect.clear(new Error('reconnect failed'));
    this.#selection.clear();
    this.#relays = [...this.#localRelays];
    this.#confirmPingId = undefined;
    this.#machine.toIdle({
      localRole: this.role, localPubkey: this.publicKey,
      relays: this.#relays, chainId: this.chainId,
      envelope: this.#envelope, retention: this.#retention,
    });
    this.#pairing.rejectWaiters(new Error('connect failed'));
    try { this.#channel.setRelays?.(this.#relays); } catch { /* channel cleanup is best-effort */ }
  }

  #cleanup(): void {
    this.#pairing.clearTimer();
    this.#machine.toClosed();
    this.#closing = false;
    if (this.#idleTimer !== undefined) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    // Settlement runs before channel teardown so a throwing unsubscribe or
    // overlap cannot skip request, waiter, and plan rejection.
    this.#rpc.requests.rejectAll(new Error('session is closed'));
    this.#pairing.rejectWaiters(new Error('session is closed'));
    this.#pairing.clear();
    try { this.#reconnect.clear(new Error('session is closed')); } catch { /* best-effort */ }
    this.#selection.clear();
    this.#rpc.requests.clear();
    this.#chunks.clear();
    this.#pqSuite = undefined;
    this.#pqSuites = undefined;
    if (this.#pqInvitePairs) {
      for (const pair of this.#pqInvitePairs.values()) pair.secretKey.fill(0);
      this.#pqInvitePairs = undefined;
    }
    this.#pqInvitePair?.secretKey.fill(0);
    this.#pqInvitePair = undefined;
    this.#pqInviteSecret = undefined;
    this.#pqSendKey?.fill(0);
    this.#pqRecvKey?.fill(0);
    this.#pqSendKey = undefined;
    this.#pqRecvKey = undefined;
    this.#confirmPingId = undefined;
    const listeners = [...this.#closeListeners];
    this.#closeListeners.clear();
    for (const listener of listeners) {
      try { listener(); } catch { /* listener errors stay isolated */ }
    }
    try { this.#unsubscribe?.(); } catch { /* channel cleanup is best-effort */ }
    this.#unsubscribe = undefined;
  }
}
