import {
  Session,
  Transport,
  normalizeChainId,
  parseConnectorUri,
  type ChainId,
  type Handler,
  type PqPolicy,
  type PqSuite,
  type ProviderEvent,
  type SessionRequest,
  type SessionResponse,
  type TransportOptions,
} from 'dapp-connect/ercx';
import type { RelayPool } from 'dapp-connect/pool';
import {
  assertEvmAccounts,
  assertEvmChainId,
  parseEvmRequest,
  type DebugHandler,
  type EvmAccounts,
  type EvmHandler,
  type EvmRequestArguments,
  type EvmRequester,
  type NostrAuthSigner,
} from 'dapp-connect/shared';
import type { SimplePool } from 'nostr-tools/pool';

export function ercXEvmHandler(handler: EvmHandler): Handler {
  return async (params, context) => {
    if (params !== undefined && (!params || typeof params !== 'object')) {
      throw new Error('ERC-X EVM params are invalid');
    }
    return handler(params ?? [], { ...context, id: String(context.id) });
  };
}

function invalidParams(message: string): Error {
  const error = new Error(message) as Error & { code?: number };
  error.code = -32602;
  return error;
}

function member(value: unknown, key: string): unknown {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function normalizeRequestedChain(value: unknown): `0x${string}` | null | undefined {
  if (value === undefined) return undefined;
  try {
    return normalizeChainId(value as ChainId);
  } catch {
    return null;
  }
}

/**
 * EIP-5792: `chainId` is required. A missing or malformed value is invalid
 * params; a different valid chain conflicts with the effective chain.
 */
function enforceSendCalls(
  params: readonly unknown[] | Record<string, unknown> | undefined,
  effective: `0x${string}`,
): void {
  const call = Array.isArray(params) ? params[0] : params;
  const chain = normalizeRequestedChain(member(call, 'chainId'));
  if (chain === undefined) throw invalidParams('wallet_sendCalls chainId is required');
  if (chain === null) throw invalidParams('wallet_sendCalls chainId is invalid');
  if (chain !== effective) {
    throw invalidParams('wallet_sendCalls chainId conflicts with effective chain');
  }
}

/** EIP-747: an optional asset chain defaults to the effective chain. */
function enforceWatchAsset(
  params: readonly unknown[] | Record<string, unknown> | undefined,
  effective: `0x${string}`,
): void {
  const asset = Array.isArray(params) ? params[0] : params;
  const chain = normalizeRequestedChain(member(member(asset, 'options'), 'chainId'));
  if (chain === null) throw invalidParams('wallet_watchAsset chainId is invalid');
  if (chain !== undefined && chain !== effective) {
    throw invalidParams('wallet_watchAsset chainId conflicts with effective chain');
  }
}

export interface ErcXDappConnectOptions {
  relays: string[];
  secretKey?: Uint8Array;
  role?: string;
  /** URI/application profile. Defaults to `dapp`. */
  profile?: 'dapp' | 'whisper';
  chainId?: number;
  origin?: string;
  /** Provider current chain; read per request to resolve the effective chain. */
  providerChainId?: () => number | `0x${string}` | undefined;
  envelope?: 'nip59' | 'nip44';
  retention?: number;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** Plaintext JSON limit; transport default is 64 KiB. */
  maxJsonBytes?: number;
  paddingBytes?: number;
  /** Hybrid PQ negotiation policy (`required` fails closed without PQ). */
  pqPolicy?: PqPolicy;
  /** Require explicit per-request chainId instead of falling back to connection default. */
  strictSignerOnly?: boolean;
  /**
   * Other optional controls supported locally. Chunk controls are transport capabilities
   * automatically when the transport supports prepared events and relay sizing.
   */
  optionalControls?: readonly string[];
  pool?: SimplePool | RelayPool;
  relayInfo?: TransportOptions['relayInfo'];
  authSigner?: NostrAuthSigner;
  debug?: DebugHandler;
}

type ErcXInviteOptions = {
  authority: string;
  scheme?: 'dapp' | 'whisper';
  chainId?: number;
  origin?: string;
  methods?: string[];
  manifest?: string;
  expiry?: number;
  envelope?: 'nip59' | 'nip44';
  retention?: number;
  pq?: PqSuite[];
  pqk?: string;
};

function transportOptions(options: ErcXDappConnectOptions): TransportOptions {
  return {
    relays: options.relays,
    ...(options.secretKey === undefined ? {} : { secretKey: options.secretKey }),
    ...(options.pool === undefined ? {} : { pool: options.pool }),
    ...(options.relayInfo === undefined ? {} : { relayInfo: options.relayInfo }),
    ...(options.authSigner === undefined ? {} : { authSigner: options.authSigner }),
    ...(options.envelope === undefined ? {} : { envelope: options.envelope }),
    ...(options.retention === undefined ? {} : { retention: options.retention }),
    ...(options.maxJsonBytes === undefined ? {} : { maxJsonBytes: options.maxJsonBytes }),
    ...(options.debug === undefined ? {} : { debug: options.debug }),
  };
}

/**
 * Shared ERC-X EVM endpoint. Both classes expose the same method surface; the
 * default application role and the local Dapp Connect invitation-direction
 * policy differ.
 */
abstract class ErcXEndpointBase implements EvmRequester {
  readonly role: string;
  readonly transport: Transport;
  readonly session: Session;
  readonly #providerChainId: ErcXDappConnectOptions['providerChainId'];
  readonly #strictSignerOnly: boolean;
  readonly #side: 'dapp' | 'wallet';

  protected constructor(options: ErcXDappConnectOptions, defaultRole: 'dapp' | 'wallet') {
    this.role = options.role ?? defaultRole;
    this.#side = defaultRole;
    this.#providerChainId = options.providerChainId;
    this.#strictSignerOnly = Boolean(options.strictSignerOnly);
    this.transport = new Transport(transportOptions(options));
    this.session = new Session({
      channel: this.transport,
      publicKey: this.transport.publicKey,
      role: this.role,
      relays: options.relays,
      profile: options.profile ?? 'dapp',
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.envelope === undefined ? {} : { envelope: options.envelope }),
      ...(options.retention === undefined ? {} : { retention: options.retention }),
      ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
      ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
      ...(options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs }),
      ...(options.paddingBytes === undefined ? {} : { paddingBytes: options.paddingBytes }),
      ...(options.pqPolicy === undefined ? {} : { pqPolicy: options.pqPolicy }),
      ...(options.optionalControls === undefined ? {} : { optionalControls: options.optionalControls }),
      ...(options.debug === undefined ? {} : { debug: options.debug }),
    });
  }

  get state() {
    return this.session.state;
  }

  get publicKey(): string {
    return this.session.publicKey;
  }

  get relays(): string[] {
    return this.session.relays;
  }

  get selectedInbound(): string[] {
    return this.session.selectedInbound;
  }

  get selectedOutbound(): string[] {
    return this.session.selectedOutbound;
  }

  createInvite(options: ErcXInviteOptions): Promise<string> {
    const scheme = options.scheme ?? this.session.profile;
    if ((scheme === 'dapp' && this.#side !== 'dapp') ||
        (scheme === 'whisper' && this.#side !== 'wallet')) {
      return Promise.reject(new Error('Dapp Connect invitation direction is invalid'));
    }
    return this.session.createInvite({
      scheme,
      authority: options.authority,
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.methods === undefined ? {} : { methods: options.methods }),
      ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
      ...(options.expiry === undefined ? {} : { expiry: options.expiry }),
      ...(options.envelope === undefined ? {} : { envelope: options.envelope }),
      ...(options.retention === undefined ? {} : { retention: options.retention }),
      ...(options.pq === undefined ? {} : { pq: options.pq }),
      ...(options.pqk === undefined ? {} : { pqk: options.pqk }),
    });
  }

  waitForSession(timeoutMs?: number): ReturnType<Session['waitForSession']> {
    return this.session.waitForSession(timeoutMs);
  }

  async accept(uri: string, options: { origin?: string } = {}) {
    const scheme = parseConnectorUri(uri).scheme;
    if ((scheme === 'dapp' && this.#side !== 'wallet') ||
        (scheme === 'whisper' && this.#side !== 'dapp')) {
      throw new Error('Dapp Connect invitation direction is invalid');
    }
    return await this.session.accept(uri, options);
  }

  handle(method: string, handler: Handler): void {
    this.session.handle(method, handler);
  }

  onEvent(handler: (event: ProviderEvent) => void): void {
    this.session.onEvent(handler);
  }

  onClose(handler: () => void): () => void {
    return this.session.onClose(handler);
  }

  handleEvm(method: string, handler: EvmHandler): void {
    const validated = parseEvmRequest({ method });
    this.session.handle(validated.method, this.#evmHandler(validated.method, handler));
  }

  /**
   * ERC-X EVM profile chain context: resolve the effective chain from request,
   * provider, then connection default and pass it to the handler context.
   */
  #evmHandler(method: string, handler: EvmHandler): Handler {
    const wrapped = ercXEvmHandler(handler);
    if (this.session.profile === 'whisper') return wrapped;
    const providerChainId = this.#providerChainId;
    const session = this.session;
    const strictSignerOnly = this.#strictSignerOnly;
    return async (params, context) => {
      const candidate = strictSignerOnly
        ? (context.chainId ?? providerChainId?.())
        : (context.chainId ?? providerChainId?.() ?? session.state.chainId);
      if (candidate === undefined) {
        const error = new Error('Chain ID is required') as Error & { code?: number };
        error.code = -32602;
        throw error;
      }
      const effective = normalizeChainId(candidate as ChainId);
      if (method === 'wallet_sendCalls') enforceSendCalls(params, effective);
      else if (method === 'wallet_watchAsset') enforceWatchAsset(params, effective);
      return wrapped(params, { ...context, chainId: effective });
    };
  }

  capabilities(): string[] {
    return this.session.capabilities();
  }

  remoteCapabilities(): Promise<string[]> {
    return this.session.remoteCapabilities();
  }

  select(methods: string[]): Promise<string[]> {
    return this.session.select(methods);
  }

  async request<T = unknown>(
    raw: EvmRequestArguments,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<T> {
    const request = parseEvmRequest(raw);
    return await this.session.request(
      request.method,
      request.params as readonly unknown[] | Record<string, unknown> | undefined,
      options,
    ) as T;
  }

  async requestChunked<T = unknown>(
    raw: EvmRequestArguments,
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<T> {
    const request = parseEvmRequest(raw);
    return await this.session.requestChunked(
      request.method,
      request.params as readonly unknown[] | Record<string, unknown> | undefined,
      options,
    ) as T;
  }

  async accounts(): Promise<EvmAccounts> {
    return assertEvmAccounts(await this.request({ method: 'eth_accounts' }));
  }

  async chainId(): Promise<string> {
    return assertEvmChainId(await this.request({ method: 'eth_chainId' }));
  }

  batch(
    requests: SessionRequest[],
    options: { chainId?: number | `0x${string}`; timeoutMs?: number } = {},
  ): Promise<SessionResponse[]> {
    return this.session.batch(requests, options);
  }

  emit(event: ProviderEvent): Promise<void> {
    return this.session.emit(event);
  }

  ping(): Promise<void> {
    return this.session.ping();
  }

  reconnect(options: { relays?: string[] } = {}): ReturnType<Session['reconnect']> {
    return this.session.reconnect(options);
  }

  async close(): Promise<void> {
    try { await this.session.close(); } finally { this.transport.close(); }
  }
}

/** ERC-X dapp/provider endpoint. The exact same method surface works in both directions. */
export class ErcXDappConnect extends ErcXEndpointBase {
  constructor(options: ErcXDappConnectOptions) {
    super(options, 'dapp');
  }
}

/** ERC-X wallet/signer endpoint. Account policy and approvals stay in handlers. */
export class ErcXDappConnectWallet extends ErcXEndpointBase {
  constructor(options: ErcXDappConnectOptions) {
    super(options, 'wallet');
  }
}

export type ErcXEndpoint = ErcXDappConnect | ErcXDappConnectWallet;
