import {
  manifestCid,
  parseAccessManifest,
  type ErcXDappConnectWallet,
  type EvmProviderError,
  type EvmRequestArguments,
} from '@dapp-connect/sdk/evm';
import { DEMO_EVM_METHODS } from './config.ts';
import type { DemoAccountReader, DemoEvmAccount } from './evm-account.ts';

export interface ApprovalContext {
  method: string;
  peerPubkey?: string | undefined;
  authority?: string | undefined;
  origin?: string | undefined;
  relays?: readonly string[] | undefined;
  sessionId?: string | undefined;
  sessionLabel?: string | undefined;
  localPubkey?: string | undefined;
}

export type DemoApproval = (
  title: string,
  detail: string,
  context?: ApprovalContext,
) => Promise<boolean>;

export interface DemoWalletCapabilitiesOptions {
  /** Public account view for reads; signing never uses a cached private key. */
  account: () => DemoAccountReader;
  chainId: string;
  approve: DemoApproval;
  onAccountChange?: () => void;
  /** Derive a transient signing key from a fresh passkey assertion. */
  signWithPasskey?: <T>(
    operation: (account: DemoEvmAccount) => T | Promise<T>,
  ) => Promise<T>;
  /** Display context for local approval; never authorization. */
  approvalContext?: () => Omit<ApprovalContext, 'method'>;
}

function values(params: EvmRequestArguments['params']): unknown[] {
  if (Array.isArray(params)) return params;
  return params && typeof params === 'object' ? [params] : [];
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Application-owned EVM handlers; pairing never grants approval. */
export class DemoWalletCapabilities {
  constructor(readonly options: DemoWalletCapabilitiesOptions) {}

  #context(method: string): ApprovalContext {
    return { method, ...(this.options.approvalContext?.() ?? {}) };
  }

  async #sign<T>(operation: (account: DemoEvmAccount) => T | Promise<T>): Promise<T> {
    if (this.options.signWithPasskey) return await this.options.signWithPasskey(operation);
    return await operation(this.options.account() as DemoEvmAccount);
  }

  async request(
    request: EvmRequestArguments,
    context?: { chainId?: number | `0x${string}` },
  ): Promise<unknown> {
    const requestedChain = typeof context?.chainId === 'number'
      ? `0x${context.chainId.toString(16)}`
      : context?.chainId;
    if (requestedChain !== undefined && requestedChain !== this.options.chainId) {
      const error = new Error(
        `Request chain ${requestedChain} does not match wallet chain ${this.options.chainId}`,
      ) as EvmProviderError;
      error.code = 4901;
      throw error;
    }
    const account = this.options.account();
    const params = values(request.params);
    switch (request.method) {
      case 'eth_chainId': return this.options.chainId;
      case 'eth_accounts': return [account.address];
      case 'eth_call': return account.call(String(object(params[0]).data ?? '0x'));
      case 'eth_estimateGas': return account.estimateGas(object(params[0]));
      case 'evm_manifest': {
        const proposed = object(params[0]).manifest;
        if (proposed === undefined) throw new Error('EVM manifest is required');
        const manifest = parseAccessManifest(proposed);
        const cid = manifestCid(manifest);
        const details = `Untrusted access context on ${manifest.chainId}: ${manifest.contracts.length} contract(s). CID: ${cid}. Acknowledgment does not approve future requests.`;
        if (!await this.options.approve('Review access context', details, this.#context(request.method))) {
          throw new Error('Rejected by user');
        }
        return { cid, accepted: true };
      }
      case 'personal_sign': {
        const message = String(params[0] ?? '');
        if (!await this.options.approve('Sign message', message, this.#context(request.method))) throw new Error('Rejected by user');
        return await this.#sign((signer) => signer.personalSign(message));
      }
      case 'eth_signTypedData_v4': {
        if (!await this.options.approve('Sign typed data', JSON.stringify(params[1], null, 2), this.#context(request.method))) {
          throw new Error('Rejected by user');
        }
        return await this.#sign((signer) => signer.signTypedData(params[1]));
      }
      case 'eth_sendTransaction': {
        const transaction = object(params[0]);
        if (!await this.options.approve('Send transaction', JSON.stringify(transaction, null, 2), this.#context(request.method))) {
          throw new Error('Rejected by user');
        }
        const hash = await this.#sign((signer) => signer.sendTransaction(transaction));
        this.options.onAccountChange?.();
        return hash;
      }
      default: throw new Error('Unsupported EVM method');
    }
  }

  bindErcx(endpoint: ErcXDappConnectWallet): void {
    for (const method of DEMO_EVM_METHODS) {
      endpoint.handleEvm(method, (params, context) => this.request({ method, params }, context));
    }
  }

}
