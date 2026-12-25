import { emitDebug, type DebugHandler } from 'dapp-connect/shared';
import { parseCaip10 } from './caip.ts';
import { WC_METHODS, type WcMethod } from './constants.ts';
import {
  decodeWcEnvelopeWithKey,
  deriveWcSymKey,
  encodeWcEnvelope,
  generateWcKeyPair,
  wcTopic,
  type WcKeyPair,
} from './crypto.ts';
import type {
  WcJsonRpcRequest,
  WcJsonRpcResponse,
  WcJsonRpcSuccess,
  WcSessionRequestParams,
} from './rpc.ts';
import type { WcRelay } from './uri.ts';
import type {
  WcDeleteParams,
  WcEventParams,
  WcExtendParams,
  WcMetadata,
  WcPingParams,
  WcProposalParams,
  WcProposalResult,
  WcReason,
  WcSessionNamespaces,
  WcSettleParams,
  WcUpdateParams,
  WalletConnectSessionOptions,
  WalletConnectSessionState,
} from './session-types.ts';
import {
  assertApproved,
  assertEventParams,
  assertExpiry,
  assertMetadata,
  assertNamespaceUpdate,
  assertProposal,
  assertReason,
  assertRelay,
  assertSessionRequest,
  assertSettlement,
  assertWcKeyPair,
  failure,
  nowSeconds,
  record,
  rpcId,
  sameRelay,
  success,
  text,
} from './session-validation.ts';

export type * from './session-types.ts';

/**
 * WalletConnect Sign session state machine. It owns WC proposal/settlement,
 * namespace, topic, key, and envelope behavior only. Relay I/O and IRN delivery are
 * supplied by the application; DappConnect is never imported here.
 */
export class WalletConnectSession {
  readonly keyPair: WcKeyPair;
  readonly #role: 'dapp' | 'wallet';
  readonly #metadata: WcMetadata;
  readonly #onRequest: WalletConnectSessionOptions['onRequest'];
  readonly #onEvent: WalletConnectSessionOptions['onEvent'];
  readonly #debug: DebugHandler | undefined;
  #state: WalletConnectSessionState;
  #proposal: { id: number; params: WcProposalParams } | undefined;
  readonly #pending = new Map<number, WalletConnectSessionState>();
  #deleteEnvelope = false;

  constructor(role: 'dapp' | 'wallet', options: WalletConnectSessionOptions) {
    assertMetadata(options.metadata);
    const keyPair = options.keyPair ?? generateWcKeyPair();
    assertWcKeyPair(keyPair);
    this.#role = role;
    this.#metadata = options.metadata;
    this.#onRequest = options.onRequest;
    this.#onEvent = options.onEvent;
    this.#debug = options.debug;
    this.keyPair = keyPair;
    this.#state = { role, status: 'idle', publicKey: keyPair.publicKey };
    emitDebug(this.#debug, 'walletconnect.session', 'created', { role }, 'info');
  }

  get role(): 'dapp' | 'wallet' {
    return this.#role;
  }

  get state(): WalletConnectSessionState {
    return structuredClone(this.#state);
  }

  #request<T>(id: number, method: WcMethod, params: T): WcJsonRpcRequest<T> {
    return { jsonrpc: '2.0', id: rpcId(id), method: WC_METHODS[method], params };
  }

  #active(): void {
    if (this.#state.status !== 'active') throw new Error('Session is not active');
    if (this.#state.expiry !== undefined && this.#state.expiry <= nowSeconds()) {
      this.#state.status = 'closed';
      this.#pending.clear();
      this.#deleteEnvelope = false;
      throw new Error('Session has expired');
    }
  }

  #deriveSession(peerPublicKey: string): { symKey: string; topic: string } {
    const symKey = deriveWcSymKey(this.keyPair.privateKey, peerPublicKey);
    return { symKey, topic: wcTopic(symKey) };
  }

  #stage(id: number, next: WalletConnectSessionState): void {
    if (this.#pending.size) {
      throw new Error('Another session transition is still pending');
    }
    this.#pending.set(id, structuredClone(this.#state));
    this.#state = next;
  }

  /** Commit a staged state transition after the peer acknowledges it. */
  acknowledge(id: number): void {
    if (!this.#pending.has(id)) return;
    this.#pending.delete(id);
    if (this.#state.status === 'closed') this.#deleteEnvelope = false;
  }

  /** Roll back a staged state transition rejected or not delivered. */
  reject(id: number): void {
    const previous = this.#pending.get(id);
    if (!previous) return;
    this.#pending.delete(id);
    this.#state = previous;
    this.#deleteEnvelope = false;
  }

  propose(
    id: number,
    params: Omit<WcProposalParams, 'proposer'>,
  ): WcJsonRpcRequest<WcProposalParams> {
    if (this.#role !== 'dapp' || this.#state.status !== 'idle') {
      throw new Error('Only an idle dapp can propose');
    }
    const complete: WcProposalParams = {
      ...params,
      proposer: { publicKey: this.keyPair.publicKey, metadata: this.#metadata },
    };
    assertProposal(complete);
    this.#proposal = { id: rpcId(id), params: complete };
    this.#state.status = 'proposed';
    emitDebug(this.#debug, 'walletconnect.session', 'proposal_created', {
      namespaces: Object.keys(complete.requiredNamespaces).length,
    }, 'info');
    return this.#request(id, 'propose', complete);
  }

  approve(
    proposal: WcJsonRpcRequest<WcProposalParams>,
    id: number,
    options: { relay: WcRelay; metadata: WcMetadata; namespaces: WcSessionNamespaces; expiry: number },
  ): { result: WcJsonRpcSuccess<WcProposalResult>; settle: WcJsonRpcRequest<WcSettleParams> } {
    if (this.#role !== 'wallet' || this.#state.status !== 'idle' ||
        proposal.method !== WC_METHODS.propose || rpcId(proposal.id) !== proposal.id) {
      throw new Error('Only an idle wallet can approve a valid proposal');
    }
    assertProposal(proposal.params);
    const namespaces = assertApproved(proposal.params.requiredNamespaces, options.namespaces);
    assertRelay(options.relay);
    if (!proposal.params.relays.some((relay) => sameRelay(relay, options.relay))) {
      throw new Error('Settlement relay does not match the proposal');
    }
    assertMetadata(options.metadata);
    const expiry = assertExpiry(options.expiry);
    rpcId(id);
    const result: WcProposalResult = { relay: options.relay, responderPublicKey: this.keyPair.publicKey };
    const settle: WcSettleParams = {
      relay: options.relay,
      controller: { publicKey: this.keyPair.publicKey, metadata: options.metadata },
      namespaces,
      expiry,
    };
    const derived = this.#deriveSession(proposal.params.proposer.publicKey);
    // The wallet owns the settlement request, so its response ID is the
    // transition acknowledgement, not the incoming proposal ID.
    this.#stage(id, {
      role: this.#role,
      status: 'active',
      publicKey: this.keyPair.publicKey,
      peerPublicKey: proposal.params.proposer.publicKey,
      ...derived,
      relay: { ...options.relay },
      ...(proposal.params.pairingTopic ? { pairingTopic: proposal.params.pairingTopic } : {}),
      namespaces: structuredClone(namespaces),
      expiry,
    });
    emitDebug(this.#debug, 'walletconnect.session', 'proposal_approved', {
      namespaces: Object.keys(namespaces).length,
    }, 'info');
    return {
      result: success(proposal.id, result),
      settle: this.#request(id, 'settle', settle),
    };
  }

  settle(
    proposalResult: WcJsonRpcSuccess<WcProposalResult>,
    settlement: WcJsonRpcRequest<WcSettleParams>,
  ): WcJsonRpcSuccess<true> {
    if (this.#role !== 'dapp' || this.#state.status !== 'proposed' || !this.#proposal ||
        !('result' in proposalResult) || proposalResult.id !== this.#proposal.id ||
        settlement.method !== WC_METHODS.settle) {
      throw new Error('Invalid session settlement');
    }
    assertSettlement(settlement.params);
    rpcId(settlement.id);
    const { controller, namespaces, expiry, relay } = settlement.params;
    if (controller.publicKey !== proposalResult.result.responderPublicKey) {
      throw new Error('Settlement controller does not match proposal response');
    }
    if (!sameRelay(relay, proposalResult.result.relay) ||
        !this.#proposal.params.relays.some((item) => sameRelay(item, relay))) {
      throw new Error('Settlement relay does not match the proposal');
    }
    const approved = assertApproved(this.#proposal.params.requiredNamespaces, namespaces);
    const derived = this.#deriveSession(controller.publicKey);
    this.#state = {
      role: this.#role,
      status: 'active',
      publicKey: this.keyPair.publicKey,
      peerPublicKey: controller.publicKey,
      ...derived,
      relay: { ...relay },
      ...(this.#proposal.params.pairingTopic ? { pairingTopic: this.#proposal.params.pairingTopic } : {}),
      namespaces: structuredClone(approved),
      expiry,
    };
    this.#proposal = undefined;
    emitDebug(this.#debug, 'walletconnect.session', 'settled', {
      namespaces: Object.keys(approved).length,
    }, 'info');
    return success(settlement.id, true);
  }

  request(id: number, params: WcSessionRequestParams): WcJsonRpcRequest<WcSessionRequestParams> {
    this.#active();
    if (this.#role !== 'dapp') throw new Error('Only the dapp can make session requests');
    const validated = assertSessionRequest(params);
    this.#assertAllowed(validated.chainId, validated.request.method);
    if (validated.request.expiry !== undefined) {
      const now = nowSeconds();
      if (validated.request.expiry < now + 300 || validated.request.expiry > now + 604_800) {
        throw new Error('Session request expiry is invalid');
      }
    }
    emitDebug(this.#debug, 'walletconnect.session', 'request_created', {
      method: validated.request.method,
    });
    return this.#request(id, 'request', validated);
  }

  event(id: number, params: WcEventParams): WcJsonRpcRequest<WcEventParams> {
    this.#active();
    if (this.#role !== 'wallet') throw new Error('Only the wallet can emit session events');
    const validated = assertEventParams(params);
    this.#assertEventAllowed(validated.chainId, validated.event.name);
    return this.#request(id, 'event', validated);
  }

  update(id: number, namespaces: WcSessionNamespaces): WcJsonRpcRequest<WcUpdateParams> {
    this.#active();
    if (this.#role !== 'wallet' || !this.#state.namespaces) {
      throw new Error('Only the wallet controller can update a session');
    }
    const validated = assertNamespaceUpdate(this.#state.namespaces, namespaces);
    rpcId(id);
    this.#stage(id, { ...structuredClone(this.#state), namespaces: structuredClone(validated) });
    return this.#request(id, 'update', { namespaces: validated });
  }

  extend(id: number, expiry: number): WcJsonRpcRequest<WcExtendParams> {
    this.#active();
    const validated = assertExpiry(expiry);
    rpcId(id);
    this.#stage(id, { ...structuredClone(this.#state), expiry: validated });
    return this.#request(id, 'extend', { expiry: validated });
  }

  ping(id: number): WcJsonRpcRequest<WcPingParams> {
    this.#active();
    return this.#request(id, 'ping', {});
  }

  delete(id: number, reason: WcReason): WcJsonRpcRequest<WcDeleteParams> {
    this.#active();
    const validated = assertReason(reason);
    rpcId(id);
    this.#stage(id, { ...structuredClone(this.#state), status: 'closed' });
    this.#deleteEnvelope = true;
    return this.#request(id, 'delete', validated);
  }

  close(): void {
    this.#state.status = 'closed';
    this.#proposal = undefined;
    this.#pending.clear();
    this.#deleteEnvelope = false;
    emitDebug(this.#debug, 'walletconnect.session', 'closed', undefined, 'info');
  }

  #scopeAllows(chainId: string, values: string[], field: 'methods' | 'events'): boolean {
    return Object.values(this.#state.namespaces ?? {}).some((scope) =>
      values.every((value) => scope[field].includes(value)) &&
      (scope.chains?.includes(chainId) ||
        scope.accounts.some((account) => parseCaip10(account).chainId === chainId)));
  }

  #assertAllowed(chainId: string, method: string): void {
    if (!this.#scopeAllows(chainId, [method], 'methods')) {
      throw new Error('Session method or chain is not authorized');
    }
  }

  #assertEventAllowed(chainId: string, name: string): void {
    if (!this.#scopeAllows(chainId, [name], 'events')) {
      throw new Error('Session event or chain is not authorized');
    }
  }

  /** Validate and handle an active-session WC JSON-RPC request. */
  async receive(raw: unknown): Promise<WcJsonRpcResponse<unknown>> {
    let id = 0;
    let method = 'unknown';
    try {
      const message = record(raw, 'Session message');
      id = rpcId(message.id);
      if (message.jsonrpc !== '2.0') throw new Error('Session JSON-RPC version is invalid');
      method = text(message.method, 'Session method', 128);
      emitDebug(this.#debug, 'walletconnect.session', 'message_received', { method });
      this.#active();
      switch (method) {
        case WC_METHODS.request: {
          if (this.#role !== 'wallet' || !this.#onRequest) return failure(id, -32601, 'Method not found');
          const params = assertSessionRequest(message.params);
          this.#assertAllowed(params.chainId, params.request.method);
          if (params.request.expiry !== undefined) {
            const now = nowSeconds();
            if (params.request.expiry < now + 300 || params.request.expiry > now + 604_800) {
              return failure(id, 8000, 'Session request expired');
            }
          }
          return success(id, await this.#onRequest(params, id));
        }
        case WC_METHODS.event: {
          if (this.#role !== 'dapp' || !this.#onEvent) return failure(id, -32601, 'Method not found');
          const params = assertEventParams(message.params);
          this.#assertEventAllowed(params.chainId, params.event.name);
          await this.#onEvent(params, id);
          return success(id, true);
        }
        case WC_METHODS.update: {
          if (this.#role !== 'dapp' || !this.#state.namespaces) {
            return failure(id, -32601, 'Method not found');
          }
          if (this.#pending.size) return failure(id, 5000, 'Session transition is pending');
          const params = record(message.params, 'Session update');
          const namespaces = assertNamespaceUpdate(this.#state.namespaces, params.namespaces);
          this.#state.namespaces = structuredClone(namespaces);
          return success(id, true);
        }
        case WC_METHODS.extend: {
          if (this.#pending.size) return failure(id, 5000, 'Session transition is pending');
          const params = record(message.params, 'Session extend');
          this.#state.expiry = assertExpiry(params.expiry);
          return success(id, true);
        }
        case WC_METHODS.ping:
          return success(id, true);
        case WC_METHODS.delete:
          assertReason(message.params);
          this.#state.status = 'closed';
          this.#pending.clear();
          this.#deleteEnvelope = true;
          return success(id, true);
        default:
          return failure(id, -32601, 'Method not found');
      }
    } catch (error) {
      emitDebug(this.#debug, 'walletconnect.session', 'message_failed', {
        method, reason: error instanceof Error ? 'error' : 'unknown',
      }, 'warn');
      return failure(id, 5000, error instanceof Error ? error.message : 'Session request failed');
    }
  }

  #envelopeActive(): void {
    if (this.#state.expiry !== undefined && this.#state.expiry <= nowSeconds()) {
      this.#state.status = 'closed';
      this.#pending.clear();
      this.#deleteEnvelope = false;
      throw new Error('Session has expired');
    }
    if (this.#state.status === 'active') return;
    if (this.#state.status === 'closed' && this.#deleteEnvelope) return;
    throw new Error('Session is not active');
  }

  /** Encrypt a WC JSON-RPC message with the established session key. */
  seal(message: WcJsonRpcRequest<unknown> | WcJsonRpcResponse<unknown>): string {
    this.#envelopeActive();
    const symKey = this.#state.symKey;
    if (!symKey) throw new Error('Session key is not established');
    const encoded = encodeWcEnvelope(JSON.stringify(message), symKey);
    if (this.#state.status === 'closed' && !this.#pending.size) this.#deleteEnvelope = false;
    return encoded;
  }

  /** Decrypt a WC session envelope and return its JSON payload. */
  open(encoded: string): unknown {
    this.#envelopeActive();
    const symKey = this.#state.symKey;
    if (!symKey) throw new Error('Session key is not established');
    return JSON.parse(decodeWcEnvelopeWithKey(
      encoded, this.keyPair.privateKey, symKey, this.#state.peerPublicKey,
    ));
  }
}
