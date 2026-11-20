import { NostrConnectClient, type NostrConnectClientOptions } from '@dapp-connect/sdk/nostrconnect';
import { parseConnectionPointer, type ConnectionPointer, type ConnectionState } from '@dapp-connect/sdk/nostrconnect';
import {
  assertEvmAccounts,
  assertEvmChainId,
  decodeEvmResult,
  encodeEvmParams,
  parseEvmRequest,
  type EvmAccounts,
  type EvmRequestArguments,
  type EvmRequester,
} from 'dapp-connect/shared';

export type {
  EvmAccounts,
  EvmHandler,
  EvmProviderError,
  EvmRequestArguments,
  EvmRequester,
} from 'dapp-connect/shared';

type DappConnectHandler = Parameters<NostrConnectClient['handle']>[1];

export type DappConnectOptions = NostrConnectClientOptions & { role?: string };

/**
 * Dapp/client side of DappConnect. It composes one Nostr Connect/NIP-46 client;
 * the active NIP-46 connection is the session. Ethereum RPC methods are sent directly
 * as NIP-46 methods with one JSON-encoded params value.
 */
export class DappConnect implements EvmRequester {
  readonly role: string;
  readonly client: NostrConnectClient;

  constructor(options: DappConnectOptions) {
    this.role = options.role ?? 'dapp';
    this.client = new NostrConnectClient({
      ...options,
      maxJsonBytes: options.maxJsonBytes ?? 1_048_576,
      maxParamBytes: options.maxParamBytes ?? 1_048_576,
    });
  }

  get state(): ConnectionState | undefined {
    return this.client.state;
  }

  /** Register an application method served by this dapp endpoint (symmetric peer). */
  handle(method: string, handler: DappConnectHandler): void {
    this.client.handle(method, handler);
  }

  /** Methods this endpoint can serve on the current connection. */
  capabilities(): string[] {
    return this.client.capabilities();
  }

  /** Ask the peer for its method set; later requests are restricted to it. */
  negotiate(): Promise<{ local: string[]; remote: string[] }> {
    return this.client.negotiate();
  }

  remoteCapabilities(): string[] | undefined {
    return this.client.remoteCapabilities();
  }

  connect(pointer: string | ConnectionPointer): Promise<ConnectionState> {
    return this.client.connect(typeof pointer === 'string' ? parseConnectionPointer(pointer) : pointer);
  }

  async request<T = unknown>(raw: EvmRequestArguments): Promise<T> {
    const request = parseEvmRequest(raw);
    const result = await this.client.request(request.method, [encodeEvmParams(request.params)]);
    return decodeEvmResult<T>(result);
  }

  async accounts(): Promise<EvmAccounts> {
    return assertEvmAccounts(await this.request({ method: 'eth_accounts' }));
  }

  async chainId(): Promise<string> {
    return assertEvmChainId(await this.request({ method: 'eth_chainId' }));
  }

  async switchChain(chainId: string): Promise<void> {
    await this.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: assertEvmChainId(chainId) }],
    });
  }

  ping(): Promise<void> {
    return this.client.ping();
  }

  logout(): Promise<void> {
    return this.client.logout();
  }

  close(): void {
    this.client.close();
  }
}
