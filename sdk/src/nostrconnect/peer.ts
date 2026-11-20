import { generateSecretKey } from 'nostr-tools';
import type { DebugHandler } from 'dapp-connect/shared';
import type { NostrAuthSigner } from 'dapp-connect/shared';
import { randomId } from 'dapp-connect/shared';
import type {
  ClientMetadata, ConnectionPointer, ConnectionState,
} from './protocol.ts';
import { NostrConnection } from './transport.ts';
import { NostrConnectClient } from './client.ts';
import { RemoteSigner } from './remote-signer.ts';
import { createBunkerUri, createNostrConnectUri, parseConnectionPointer } from './uri.ts';
import type { Nip46Handler } from './rpc.ts';

/** NIP-46 pairing primitive, not an application role. */
export type NostrConnectPairing = 'client' | 'signer';

export interface NostrConnectPeerOptions {
  pairing: NostrConnectPairing;
  relays: string[];
  metadata?: ClientMetadata;
  permissions?: string[];
  secretKey?: Uint8Array;
  pairingTimeoutMs?: number;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  onAuthUrl?: (url: string) => void;
  /** Sign NIP-42 challenges with an application-owned key instead of the transport key. */
  authSigner?: NostrAuthSigner;
  /** Fetch NIP-11 limits and reject oversized publishes before they are dropped. */
  relayInfo?: boolean;
  /** Explicit diagnostics callback; disabled when omitted. */
  debug?: DebugHandler;
}

/**
 * One side of an A–B NIP-46 connection. Both sides use this class; pairing only
 * selects which standard invite/accept primitive is used. Either side can serve
 * handlers and send requests after pairing.
 */
type PeerRole =
  | { kind: 'client'; client: NostrConnectClient }
  | { kind: 'signer'; signer: RemoteSigner };

export class NostrConnectPeer {
  readonly pairing: NostrConnectPairing;
  readonly publicKey: string;
  readonly #transport: NostrConnection;
  readonly #role: PeerRole;
  readonly #pairingTimeoutMs: number;
  readonly #metadata: ClientMetadata | undefined;
  readonly #permissions: string[];
  #invite: string | undefined;
  #closed = false;

  constructor(options: NostrConnectPeerOptions) {
    if (!options.relays.length) throw new Error('NIP-46 relays are required');
    if (options.pairing !== 'client' && options.pairing !== 'signer') {
      throw new Error('NIP-46 pairing is invalid');
    }
    this.pairing = options.pairing;
    const secretKey = options.secretKey ?? generateSecretKey();
    this.#transport = new NostrConnection({
      relays: options.relays,
      secretKey,
      ...(options.authSigner === undefined ? {} : { authSigner: options.authSigner }),
      ...(options.relayInfo === undefined ? {} : { relayInfo: options.relayInfo }),
      ...(options.debug !== undefined ? { debug: options.debug } : {}),
    });
    this.publicKey = this.#transport.publicKey;
    this.#pairingTimeoutMs = options.pairingTimeoutMs ?? 30_000;
    this.#metadata = options.metadata;
    this.#permissions = options.permissions ?? [];
    const common = {
      secretKey,
      channel: this.#transport,
      ...(options.pairingTimeoutMs !== undefined ? { pairingTimeoutMs: options.pairingTimeoutMs } : {}),
      ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
      ...(options.authTimeoutMs !== undefined ? { authTimeoutMs: options.authTimeoutMs } : {}),
      ...(options.onAuthUrl !== undefined ? { onAuthUrl: options.onAuthUrl } : {}),
      ...(options.debug !== undefined ? { debug: options.debug } : {}),
    };
    this.#role = this.pairing === 'client'
      ? {
          kind: 'client',
          client: new NostrConnectClient({
            ...common,
            ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
            permissions: this.#permissions,
          }),
        }
      : {
          kind: 'signer',
          signer: new RemoteSigner({ ...common, relays: this.#transport.relays }),
        };
  }

  get state(): ConnectionState | undefined {
    return this.#role.kind === 'client'
      ? this.#role.client.state
      : this.#role.signer.state;
  }

  get relays(): string[] {
    return [...this.#transport.relays];
  }

  /** Stable `nostrconnect://` (client) or `bunker://` (signer) invitation. */
  prepare(): Promise<string> {
    if (this.#closed) return Promise.reject(new Error('NIP-46 peer is closed'));
    this.#invite ??= this.pairing === 'client'
      ? createNostrConnectUri({
        clientSecretKey: this.#transport.secretKey,
        relays: this.#transport.relays,
        ...(this.#metadata !== undefined ? { metadata: this.#metadata } : {}),
        permissions: this.#permissions,
      })
      : createBunkerUri({
        remoteSignerSecretKey: this.#transport.secretKey,
        relays: this.#transport.relays,
        secret: randomId(),
      });
    return Promise.resolve(this.#invite);
  }

  /** Pair; signer-side pairing resolves after the peer is active. */
  async connect(input?: string | ConnectionPointer): Promise<ConnectionState> {
    if (this.#closed) throw new Error('NIP-46 peer is closed');
    const value = input ?? this.#invite;
    if (!value) throw new Error('Call prepare() or pass a connection URI');
    const pointer = typeof value === 'string' ? parseConnectionPointer(value) : value;
    if (this.#role.kind === 'client') return this.#role.client.connect(pointer);
    await this.#role.signer.accept(pointer);
    return this.#role.signer.waitForActive(this.#pairingTimeoutMs);
  }

  async waitForSession(timeoutMs = this.#pairingTimeoutMs): Promise<ConnectionState> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Session wait timeout is invalid');
    if (this.#role.kind === 'signer') return this.#role.signer.waitForActive(timeoutMs);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const state = this.state;
      if (state?.status === 'active') return state;
      if (this.#closed || state?.status === 'closed') throw new Error('NIP-46 peer is closed');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('NIP-46 session timed out');
  }

  handle(method: string, handler: Nip46Handler): void {
    if (this.#role.kind === 'client') this.#role.client.handle(method, handler);
    else this.#role.signer.handle(method, handler);
  }

  request(method: string, params: string[] = []): Promise<string> {
    if (this.#closed) return Promise.reject(new Error('NIP-46 peer is closed'));
    if (this.#role.kind === 'client') return this.#role.client.request(method, params);
    const rpc = this.#role.signer.rpc;
    if (!rpc) return Promise.reject(new Error('NIP-46 peer is not connected'));
    return rpc.request(method, params);
  }

  respond(id: string, result: string): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('NIP-46 peer is closed'));
    if (this.#role.kind === 'signer') return this.#role.signer.respond(id, result);
    const rpc = this.#role.client.rpc;
    if (!rpc) return Promise.reject(new Error('NIP-46 peer is not connected'));
    return rpc.respond(id, result);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#role.kind === 'client') this.#role.client.close();
    else this.#role.signer.close();
    this.#transport.close();
  }
}
