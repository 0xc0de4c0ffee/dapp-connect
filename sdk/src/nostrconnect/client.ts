import { verifyEvent, type Event, type EventTemplate } from 'nostr-tools';
import { ConnectionRpc } from './rpc.ts';
import { Nip46Endpoint, type Nip46EndpointOptions } from './endpoint.ts';
import { pairingTimeout } from './options.ts';
import { normalizeConnectionPointer } from './uri.ts';
import { Nip46Error } from './errors.ts';
import { emitDebug } from 'dapp-connect/shared';
import { HEX_32 } from 'dapp-connect/shared';
import {
  parseMetadata,
  parseResponse,
  permissionList,
  relayList,
  type BunkerPointer,
  type ClientMetadata,
  type ConnectionPointer,
  type ConnectionState,
  type NostrConnectPointer,
} from './protocol.ts';

export interface NostrConnectClientOptions extends Nip46EndpointOptions {
  permissions?: string[];
  metadata?: ClientMetadata;
}
interface ConnectAttempt {
  cancelled: boolean;
  rpc?: ConnectionRpc;
  unsubscribe?: () => void;
  cancelWait?: () => void;
}

export class NostrConnectClient extends Nip46Endpoint<NostrConnectClientOptions> {
  #userPubkey: string | undefined;
  #connecting: ConnectAttempt | undefined;
  constructor(options: NostrConnectClientOptions) {
    super(options);
  }
  async connect(pointerValue: ConnectionPointer): Promise<ConnectionState> {
    if (this.currentState?.status === 'active') throw new Nip46Error('Client is already connected', 'conflict');
    if (this.#connecting) throw new Nip46Error('Client connection is already in progress', 'conflict');
    const pointer = normalizeConnectionPointer(pointerValue);
    const attempt: ConnectAttempt = { cancelled: false };
    this.#connecting = attempt;
    this.setState(undefined);
    this.#userPubkey = undefined;
    emitDebug(this.options.debug, 'nostr.client', 'connect_started', {
      kind: pointer.kind,
      relays: pointer.relays.length,
    }, 'info');
    try {
      this.options.channel.setRelays?.(pointer.relays);
      const state = pointer.kind === 'bunker'
        ? await this.#fromBunker(pointer, attempt)
        : await this.#fromNostrConnect(pointer, attempt);
      emitDebug(this.options.debug, 'nostr.client', 'connect_succeeded', {
        relays: state.relays.length,
      }, 'info');
      return state;
    } catch (error) {
      emitDebug(this.options.debug, 'nostr.client', 'connect_failed', {
        reason: error instanceof Nip46Error ? error.code : 'error',
      }, 'warn');
      throw error;
    } finally {
      if (this.#connecting === attempt) this.#connecting = undefined;
    }
  }
  async #fromBunker(pointer: BunkerPointer, attempt: ConnectAttempt): Promise<ConnectionState> {
    const permissions = permissionList(this.options.permissions);
    const metadata = parseMetadata(this.options.metadata);
    const rpc = this.createRpc(pointer.remoteSignerPubkey, pointer.relays);
    attempt.rpc = rpc;
    this.startRpc(rpc);
    const params = [pointer.remoteSignerPubkey, pointer.secret ?? ''];
    if (metadata) {
      params.push(permissions.join(','), JSON.stringify(metadata));
    } else if (permissions.length > 0) {
      params.push(permissions.join(','));
    }
    let result: string;
    try { result = await rpc.request('connect', params, pairingTimeout(this.options.pairingTimeoutMs)); }
    catch (error) { rpc.close(); throw error; }
    if (this.#connecting !== attempt || attempt.cancelled) {
      rpc.close();
      throw new Nip46Error('NIP-46 connect cancelled', 'cancelled');
    }
    if (result !== 'ack' && result !== pointer.secret) { rpc.close(); throw new Nip46Error('NIP-46 connect secret mismatch', 'invalid_response'); }
    this.attachRpc(rpc);
    this.setState({ status: 'active', clientPubkey: this.publicKey,
      remoteSignerPubkey: pointer.remoteSignerPubkey, relays: [...pointer.relays], permissions,
      ...(metadata ? { metadata } : {}) });
    try {
      await this.switchRelays();
      if (this.#connecting !== attempt || attempt.cancelled || this.rpc !== rpc ||
          this.currentState?.status !== 'active') throw new Nip46Error('NIP-46 connect cancelled', 'cancelled');
    } catch (error) {
      if (this.#connecting === attempt) this.close();
      else rpc.close();
      throw error;
    }
    return this.state!;
  }
  async #fromNostrConnect(pointer: NostrConnectPointer, attempt: ConnectAttempt): Promise<ConnectionState> {
    if (pointer.clientPubkey !== this.publicKey) throw new Nip46Error('NostrConnect URI belongs to another client', 'invalid_input');
    const timeoutMs = pairingTimeout(this.options.pairingTimeoutMs);
    let resolveReply!: (reply: { sender: string }) => void;
    const replyPromise = new Promise<{ sender: string }>((resolve) => { resolveReply = resolve; });
    const unsubscribe = this.options.channel.subscribe((sender, payload) => {
      if (this.#connecting !== attempt || attempt.cancelled || this.rpc) return;
      try {
        const reply = parseResponse(payload);
        if (reply.error !== undefined || reply.result !== pointer.secret) return;
        resolveReply({ sender });
      } catch { /* Not a valid connect response. */ }
    });
    attempt.unsubscribe = unsubscribe;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const paired = await Promise.race([
        (async () => { await this.options.channel.ready?.(); return replyPromise; })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Nip46Error('NIP-46 connect timed out', 'timeout')), timeoutMs);
        }),
        new Promise<never>((_, reject) => {
          attempt.cancelWait = () => reject(new Nip46Error('NIP-46 connect cancelled', 'cancelled'));
        }),
      ]);
      if (this.#connecting !== attempt || attempt.cancelled) throw new Nip46Error('NIP-46 connect cancelled', 'cancelled');
      unsubscribe();
      delete attempt.unsubscribe;
      const rpc = this.createRpc(paired.sender, pointer.relays);
      attempt.rpc = rpc;
      this.attachRpc(rpc);
      this.startRpc(rpc);
      this.setState({ status: 'active', clientPubkey: this.publicKey, remoteSignerPubkey: paired.sender,
        relays: [...pointer.relays], permissions: [...pointer.permissions],
        ...(pointer.metadata ? { metadata: pointer.metadata } : {}) });
    } catch (error) {
      unsubscribe();
      delete attempt.unsubscribe;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      delete attempt.cancelWait;
    }
    const rpc = attempt.rpc!;
    try {
      await this.switchRelays();
      if (this.#connecting !== attempt || attempt.cancelled || this.rpc !== rpc ||
          this.currentState?.status !== 'active') throw new Nip46Error('NIP-46 connect cancelled', 'cancelled');
    } catch (error) {
      if (this.#connecting === attempt) this.close();
      else rpc.close();
      throw error;
    }
    return this.state!;
  }
  request(method: string, params: string[] = []): Promise<string> {
    if (!this.rpc || this.currentState?.status !== 'active') return Promise.reject(new Nip46Error('Client is not connected', 'not_connected'));
    return this.rpc.request(method, params);
  }

  override capabilities(): string[] {
    return this.rpc?.capabilities() ?? [];
  }

  /** Register an application method served by this client (symmetric peer). */
  override handle(method: string, handler: Parameters<ConnectionRpc['handle']>[1]): void {
    if (['connect', 'ping', 'switch_relays', 'logout', 'capabilities'].includes(method)) {
      throw new Nip46Error('Method is reserved by NIP-46', 'invalid_input');
    }
    super.handle(method, handler);
  }
  async ping(): Promise<void> { if (await this.request('ping') !== 'pong') throw new Nip46Error('Invalid pong', 'invalid_response'); }
  async switchRelays(): Promise<boolean> {
    const rpc = this.rpc;
    if (!rpc || this.currentState?.status !== 'active') return false;
    const response = await rpc.request('switch_relays');
    let result: string[] | null;
    try {
      result = JSON.parse(response) as string[] | null;
    } catch (error) {
      throw new Nip46Error('Remote signer returned invalid relays', 'invalid_response', { cause: error });
    }
    if (this.rpc !== rpc || this.currentState?.status !== 'active') throw new Nip46Error('Client is not connected', 'not_connected');
    if (!result) return false;
    let relays: string[];
    try {
      relays = relayList(result);
    } catch (error) {
      throw new Nip46Error('Remote signer returned invalid relays', 'invalid_response', { cause: error });
    }
    const state = this.currentState!;
    if (JSON.stringify([...relays].sort()) === JSON.stringify([...state.relays].sort())) return false;
    rpc.setRelays(relays);
    state.relays = [...relays];
    return true;
  }
  async getPublicKey(): Promise<string> {
    if (!this.#userPubkey) {
      const pubkey = await this.request('get_public_key');
      if (!HEX_32.test(pubkey)) throw new Nip46Error('Remote signer returned an invalid user pubkey', 'invalid_response');
      this.#userPubkey = pubkey;
    }
    return this.#userPubkey;
  }
  async signEvent(template: EventTemplate): Promise<Event> {
    const expectedPubkey = this.#userPubkey ?? await this.getPublicKey();
    const response = await this.request('sign_event', [JSON.stringify(template)]);
    let event: Event;
    try {
      event = JSON.parse(response) as Event;
    } catch (error) {
      throw new Nip46Error('Remote signer returned an invalid event', 'invalid_response', { cause: error });
    }
    if (!verifyEvent(event)) throw new Nip46Error('Remote signer returned an invalid event', 'invalid_response');
    if (event.pubkey !== expectedPubkey) {
      throw new Nip46Error('Remote signer returned an event for another user', 'invalid_response');
    }
    if (event.kind !== template.kind || event.content !== template.content ||
        event.created_at !== template.created_at ||
        JSON.stringify(event.tags) !== JSON.stringify(template.tags)) {
      throw new Nip46Error('Remote signer changed the requested event', 'invalid_response');
    }
    return event;
  }
  nip04Encrypt(pubkey: string, plaintext: string): Promise<string> {
    return this.request('nip04_encrypt', [pubkey, plaintext]);
  }
  nip04Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    return this.request('nip04_decrypt', [pubkey, ciphertext]);
  }
  nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    return this.request('nip44_encrypt', [pubkey, plaintext]);
  }
  nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    return this.request('nip44_decrypt', [pubkey, ciphertext]);
  }
  async logout(): Promise<void> {
    try {
      if (await this.request('logout') !== 'ack') throw new Nip46Error('Invalid logout acknowledgement', 'invalid_response');
    } finally {
      this.close();
    }
  }
  close(): void {
    const attempt = this.#connecting;
    if (attempt) {
      attempt.cancelled = true;
      this.#connecting = undefined;
      attempt.cancelWait?.();
      attempt.unsubscribe?.();
      attempt.rpc?.close();
    }
    this.closeRpc();
    emitDebug(this.options.debug, 'nostr.client', 'closed', undefined, 'info');
  }
}
