import { ConnectionRpc, type Nip46Handler } from './rpc.ts';
import { Nip46Endpoint, type Nip46EndpointOptions } from './endpoint.ts';
import { pairingTimeout } from './options.ts';
import { Nip46Error } from './errors.ts';
import { normalizeConnectionPointer } from './uri.ts';
import { emitDebug } from 'dapp-connect/shared';
import { randomId } from 'dapp-connect/shared';
import {
  parseMetadata,
  parseRequest,
  permissionList,
  relayList,
  type ClientMetadata,
  type ConnectionPointer,
  type ConnectionState,
  type NostrConnectPointer,
} from './protocol.ts';

export interface ConnectionSecretStore {
  claim(secret: string): boolean | Promise<boolean>;
  release(secret: string): void | Promise<void>;
}

export interface RemoteSignerOptions extends Nip46EndpointOptions {
  relays: string[];
  secretStore?: ConnectionSecretStore;
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Nip46Error('NIP-46 connect timed out', 'timeout')), timeoutMs);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** NIP-46 remote-signer transport/session. Account signing stays in handlers. */
export class RemoteSigner extends Nip46Endpoint<RemoteSignerOptions> {
  readonly relays: string[];
  #expectedSecret: string | undefined;
  readonly #consumedSecrets = new Set<string>();
  #acceptRelays: string[] | undefined;
  #acceptGeneration = 0;
  #bunkerClaimPending = false;
  #accepting = false;
  #unsubscribe: (() => void) | undefined;
  #activeWaiters: Array<{
    resolve: (state: ConnectionState) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  constructor(options: RemoteSignerOptions) {
    super(options);
    this.relays = relayList(options.relays);
  }
  /** Methods this signer can serve after pairing, including application handlers. */
  get methods(): string[] {
    return ['logout', 'ping', 'switch_relays', ...this.applicationHandlers()].sort();
  }

  override capabilities(): string[] {
    return this.rpc?.capabilities() ?? [...this.methods, 'capabilities'].sort();
  }
  override handle(method: string, handler: Nip46Handler): void {
    if (['connect', 'ping', 'switch_relays', 'logout', 'capabilities'].includes(method)) {
      throw new Nip46Error('Method is reserved by NIP-46', 'invalid_input');
    }
    super.handle(method, handler);
  }
  async accept(pointerValue: ConnectionPointer): Promise<void> {
    if (this.currentState?.status === 'active' || this.rpc || this.#unsubscribe || this.#accepting) {
      throw new Nip46Error('Remote signer is already connecting or connected', 'conflict');
    }
    const pointer = normalizeConnectionPointer(pointerValue);
    if (pointer.secret && this.#consumedSecrets.has(pointer.secret)) {
      throw new Nip46Error('Connection secret has already been used', 'secret_reused');
    }
    const generation = ++this.#acceptGeneration;
    this.#accepting = true;
    try {
      emitDebug(this.options.debug, 'nostr.signer', 'accept_started', {
        kind: pointer.kind,
        relays: pointer.relays.length,
      }, 'info');
      if (pointer.kind === 'nostrconnect') {
        await this.#acceptNostrConnect(pointer, generation);
        return;
      }
      if (pointer.remoteSignerPubkey !== this.publicKey) {
        throw new Nip46Error('Bunker URI belongs to another signer', 'invalid_input');
      }
      this.#expectedSecret = pointer.secret;
      this.#acceptRelays = [...pointer.relays];
      this.options.channel.setRelays?.(pointer.relays);
      this.#subscribeBunker(generation);
      try {
        await within(Promise.resolve(this.options.channel.ready?.()), pairingTimeout(this.options.pairingTimeoutMs));
        if (generation !== this.#acceptGeneration) throw new Nip46Error('Remote signer acceptance closed', 'closed');
      } catch (error) {
        if (generation === this.#acceptGeneration) this.close();
        throw error;
      }
    } finally {
      if (this.#acceptGeneration === generation) this.#accepting = false;
    }
  }
  /** Resolve when a peer activates this signer, or reject on timeout/close. */
  waitForActive(timeoutMs = pairingTimeout(this.options.pairingTimeoutMs)): Promise<ConnectionState> {
    const timeout = pairingTimeout(timeoutMs);
    const state = this.state;
    if (state?.status === 'active') return Promise.resolve(state);
    if (state?.status === 'closed') {
      return Promise.reject(new Nip46Error('Remote signer is closed', 'closed'));
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (state: ConnectionState) => resolve(state),
        reject,
        timer: setTimeout(() => {
          this.#activeWaiters = this.#activeWaiters.filter((item) => item !== waiter);
          reject(new Nip46Error('NIP-46 session timed out', 'timeout'));
        }, timeout),
      };
      (waiter.timer as unknown as { unref?: () => void }).unref?.();
      this.#activeWaiters.push(waiter);
    });
  }

  #settleActive(): void {
    if (!this.currentState || this.currentState.status !== 'active') return;
    const waiters = this.#activeWaiters;
    this.#activeWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(this.state!);
    }
  }

  #rejectActive(error: Error): void {
    const waiters = this.#activeWaiters;
    this.#activeWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  #subscribeBunker(generation = this.#acceptGeneration): void {
    this.#unsubscribe = this.options.channel.subscribe((sender, payload) => {
      void this.#acceptBunker(sender, payload, generation).catch(() => undefined);
    });
  }
  async #acceptBunker(sender: string, payload: string, generation: number): Promise<void> {
    if (this.rpc || this.#bunkerClaimPending || generation !== this.#acceptGeneration) return;
    const relays = this.#acceptRelays ?? this.relays;
    let req: ReturnType<typeof parseRequest>;
    try {
      req = parseRequest(payload, this.options.maxJsonBytes, this.options.maxParamBytes);
    } catch (error) {
      let raw: Record<string, unknown> | undefined;
      try {
        const parsed: unknown = JSON.parse(payload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          raw = parsed as Record<string, unknown>;
        }
      } catch { return; }
      if (!raw || raw.method !== 'connect' || !Array.isArray(raw.params) ||
          raw.params[0] !== this.publicKey ||
          typeof raw.id !== 'string' || !raw.id || raw.id.length > 128) return;
      await this.options.channel.send(sender, JSON.stringify({
        id: raw.id, error: error instanceof Error ? error.message : 'connect request is invalid',
      }), relays);
      return;
    }
    if (req.method !== 'connect' || req.params[0] !== this.publicKey) return;
    const expected = this.#expectedSecret ?? '';
    if ((req.params[1] ?? '') !== expected) {
      return this.options.channel.send(sender, JSON.stringify({ id: req.id, error: 'secret mismatch' }), relays);
    }
    let permissions: string[];
    let meta: ReturnType<typeof parseMetadata>;
    try {
      permissions = permissionList(req.params[2]);
      meta = parseMetadata(req.params[3]);
    } catch (error) {
      await this.options.channel.send(sender, JSON.stringify({
        id: req.id, error: error instanceof Error ? error.message : 'connect request is invalid',
      }), relays);
      return;
    }
    this.#bunkerClaimPending = true;
    let claimed = false;
    let rpc: ConnectionRpc | undefined;
    try {
      try {
        claimed = await this.#claimSecret(expected, pairingTimeout(this.options.pairingTimeoutMs));
      } catch (error) {
        await this.options.channel.send(sender, JSON.stringify({
          id: req.id, error: error instanceof Error ? error.message : 'Connection secret store failed',
        }), relays);
        return;
      }
      if (generation !== this.#acceptGeneration) {
        await this.#releaseSecret(expected, claimed);
        return;
      }
      rpc = this.#activate(sender, permissions, meta, relays);
      await this.options.channel.send(sender, JSON.stringify({ id: req.id, result: expected || 'ack' }), relays);
      if (expected) this.#consumedSecrets.add(expected);
      this.#expectedSecret = undefined;
      this.#acceptRelays = undefined;
    } catch (error) {
      if (rpc && this.rpc === rpc) {
        this.close();
        await this.#releaseSecret(expected, claimed);
        this.#expectedSecret = expected;
        this.#subscribeBunker();
      }
      throw error;
    } finally {
      this.#bunkerClaimPending = false;
    }
  }
  async #acceptNostrConnect(pointer: NostrConnectPointer, generation: number): Promise<void> {
    const timeoutMs = pairingTimeout(this.options.pairingTimeoutMs);
    const started = Date.now();
    this.options.channel.setRelays?.(pointer.relays);
    let claimed = false;
    try {
      await within(Promise.resolve(this.options.channel.ready?.()), timeoutMs);
      if (generation !== this.#acceptGeneration) throw new Nip46Error('Remote signer acceptance closed', 'closed');
      const remaining = Math.max(1, timeoutMs - (Date.now() - started));
      claimed = await this.#claimSecret(pointer.secret, remaining);
      const sendRemaining = Math.max(1, timeoutMs - (Date.now() - started));
      await within(this.options.channel.send(pointer.clientPubkey,
        JSON.stringify({ id: randomId(), result: pointer.secret }), pointer.relays), sendRemaining);
      if (generation !== this.#acceptGeneration) throw new Nip46Error('Remote signer acceptance closed', 'closed');
      this.#activate(pointer.clientPubkey, pointer.permissions, pointer.metadata, pointer.relays);
      this.#consumedSecrets.add(pointer.secret);
    } catch (error) {
      let failure = error;
      try {
        await this.#releaseSecret(pointer.secret, claimed);
      } catch (releaseError) {
        failure = releaseError;
      }
      // A superseded attempt may finish after a newer acceptance has started.
      // Releasing its own durable claim must not close the newer session.
      if (generation === this.#acceptGeneration) this.close();
      throw failure;
    }
  }
  async #claimSecret(secret: string, timeoutMs: number): Promise<boolean> {
    if (!secret || !this.options.secretStore) return false;
    const store = this.options.secretStore;
    const claim = Promise.resolve().then(() => store.claim(secret));
    let claimed: boolean;
    try {
      claimed = await within(claim, timeoutMs);
    } catch (error) {
      if (error instanceof Nip46Error && error.code === 'timeout') {
        void claim.then(async (late) => { if (late) await store.release(secret); }).catch(() => undefined);
        throw error;
      }
      throw new Nip46Error('Connection secret store failed', 'store_error', { cause: error });
    }
    if (!claimed) throw new Nip46Error('Connection secret has already been used', 'secret_reused');
    return true;
  }
  async #releaseSecret(secret: string, claimed: boolean): Promise<void> {
    if (!claimed || !secret || !this.options.secretStore) return;
    try {
      await this.options.secretStore.release(secret);
    } catch (error) {
      throw new Nip46Error('Connection secret store failed', 'store_error', { cause: error });
    }
  }
  #activate(clientPubkey: string, permissions: string[], meta?: ClientMetadata, initialRelays = this.relays): ConnectionRpc {
    this.#unsubscribe?.(); this.#unsubscribe = undefined;
    this.options.channel.setRelays?.(initialRelays);
    const rpc = this.createRpc(clientPubkey, initialRelays);
    this.attachRpc(rpc);
    rpc.handle('ping', () => 'pong');
    rpc.handle('switch_relays', () => JSON.stringify(this.relays));
    rpc.afterResponse('switch_relays', () => {
      if (this.rpc !== rpc) return;
      rpc.setRelays(this.relays);
      if (this.currentState) this.currentState.relays = [...this.relays];
    });
    rpc.afterResponse('logout', () => { if (this.rpc === rpc) this.close(); });
    rpc.handle('logout', () => 'ack');
    this.startRpc(rpc);
    this.setState({ status: 'active', clientPubkey, remoteSignerPubkey: this.publicKey,
      relays: [...initialRelays], permissions, ...(meta ? { metadata: meta } : {}) });
    this.#settleActive();
    emitDebug(this.options.debug, 'nostr.signer', 'activated', {
      relays: initialRelays.length,
      permissions: permissions.length,
    }, 'info');
    return rpc;
  }
  close(): void {
    this.#acceptGeneration++;
    this.#accepting = false;
    this.#unsubscribe?.(); this.#unsubscribe = undefined;
    this.#expectedSecret = undefined;
    this.#acceptRelays = undefined;
    this.closeRpc();
    this.#rejectActive(new Nip46Error('Remote signer is closed', 'closed'));
    emitDebug(this.options.debug, 'nostr.signer', 'closed', undefined, 'info');
  }
}
