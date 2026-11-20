import { RemoteSigner, type RemoteSignerOptions } from '@dapp-connect/sdk/nostrconnect';
import { parseConnectionPointer, type ConnectionPointer, type ConnectionState } from '@dapp-connect/sdk/nostrconnect';
import type { EvmHandler } from 'dapp-connect/shared';
import { handle } from './peer.ts';

type DappConnectHandler = Parameters<RemoteSigner['handle']>[1];

export type DappConnectWalletOptions = RemoteSignerOptions & { role?: string };

/**
 * Wallet/signer side of DappConnect. It composes one NIP-46 remote signer; account
 * keys, supported chains, approvals, and authorization remain application-owned.
 */
export class DappConnectWallet {
  readonly role: string;
  readonly signer: RemoteSigner;

  constructor(options: DappConnectWalletOptions) {
    this.role = options.role ?? 'wallet';
    this.signer = new RemoteSigner({
      ...options,
      maxJsonBytes: options.maxJsonBytes ?? 1_048_576,
      maxParamBytes: options.maxParamBytes ?? 1_048_576,
    });
  }

  get state(): ConnectionState | undefined {
    return this.signer.state;
  }

  get methods(): string[] {
    return this.signer.methods;
  }

  /** Methods this endpoint can serve on the current connection. */
  capabilities(): string[] {
    return this.signer.capabilities();
  }

  /** Ask the peer for its method set; later requests are restricted to it. */
  negotiate(): Promise<{ local: string[]; remote: string[] }> {
    return this.signer.negotiate();
  }

  remoteCapabilities(): string[] | undefined {
    return this.signer.remoteCapabilities();
  }

  /** Register a standard NIP-46 application method. */
  handle(method: string, handler: DappConnectHandler): void {
    this.signer.handle(method, handler);
  }

  /** Register an Ethereum RPC method with the DappConnect JSON parameter codec. */
  handleEvm(method: string, handler: EvmHandler): void {
    handle(this.signer, method, handler);
  }

  accept(pointer: string | ConnectionPointer): Promise<void> {
    return this.signer.accept(typeof pointer === 'string' ? parseConnectionPointer(pointer) : pointer);
  }

  respond(id: string, result: string): Promise<void> {
    return this.signer.respond(id, result);
  }

  close(): void {
    this.signer.close();
  }
}
