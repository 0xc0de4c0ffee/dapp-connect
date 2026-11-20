import { getPublicKey } from 'nostr-tools';
import type { ConnectionChannel } from 'dapp-connect/shared';
import { ConnectionRpc, type Nip46Handler } from './rpc.ts';
import { clone } from 'dapp-connect/shared';
import { Nip46Error } from './errors.ts';
import { rpcOptions, type Nip46TimingOptions } from './options.ts';
import type { ConnectionState } from './protocol.ts';

export interface Nip46EndpointOptions extends Nip46TimingOptions {
  secretKey: Uint8Array;
  channel: ConnectionChannel;
  onAuthUrl?: (url: string) => void;
  pairingTimeoutMs?: number;
}

/** Shared NIP-46 RPC lifecycle and method registry for client and signer roles. */
export abstract class Nip46Endpoint<TOptions extends Nip46EndpointOptions> {
  readonly publicKey: string;
  rpc: ConnectionRpc | undefined;
  #state: ConnectionState | undefined;
  readonly #pendingHandlers = new Map<string, Nip46Handler>();

  protected constructor(readonly options: TOptions) {
    this.publicKey = getPublicKey(options.secretKey);
  }

  get state(): ConnectionState | undefined {
    return this.#state ? clone(this.#state) : undefined;
  }

  protected get currentState(): ConnectionState | undefined {
    return this.#state;
  }

  protected setState(state: ConnectionState | undefined): void {
    this.#state = state;
  }

  handle(method: string, handler: Nip46Handler): void {
    this.#pendingHandlers.set(method, handler);
    this.rpc?.handle(method, handler);
  }

  capabilities(): string[] {
    return this.rpc?.capabilities() ?? [...this.#pendingHandlers.keys(), 'capabilities'].sort();
  }

  async negotiate(): Promise<{ local: string[]; remote: string[] }> {
    if (!this.rpc) throw new Nip46Error('NIP-46 endpoint is not connected', 'not_connected');
    return this.rpc.negotiate();
  }

  remoteCapabilities(): string[] | undefined {
    return this.rpc?.remoteCapabilities();
  }

  async respond(id: string, result: string): Promise<void> {
    if (!this.rpc || this.currentState?.status !== 'active') {
      throw new Nip46Error('NIP-46 endpoint is not connected', 'not_connected');
    }
    await this.rpc.respond(id, result);
  }

  protected createRpc(peerPubkey: string, relays: string[]): ConnectionRpc {
    return new ConnectionRpc(
      this.options.channel, peerPubkey, relays, this.options.onAuthUrl,
      rpcOptions(this.options),
    );
  }

  protected attachRpc(rpc: ConnectionRpc): void {
    this.rpc = rpc;
  }

  protected startRpc(rpc: ConnectionRpc): void {
    this.applyHandlers(rpc);
    rpc.start();
  }

  protected applicationHandlers(): Iterable<string> {
    return this.#pendingHandlers.keys();
  }

  protected applyHandlers(rpc: ConnectionRpc): void {
    for (const [method, handler] of this.#pendingHandlers) rpc.handle(method, handler);
  }

  protected closeRpc(): void {
    this.rpc?.close();
    this.rpc = undefined;
    if (this.#state) this.#state.status = 'closed';
  }
}
