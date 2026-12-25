import {
  manifestCid,
  parseAccessManifest,
  type ErcXDappConnectWallet,
  type EvmProviderError,
  type EvmRequestArguments,
} from '@dapp-connect/sdk/evm';
import { DEMO_EVM_METHODS } from './config.ts';
import type { DemoEvmAccount } from './evm-account.ts';

export type DemoApproval = (title: string, detail: string) => Promise<boolean>;

export interface DemoWalletCapabilitiesOptions {
  account: () => DemoEvmAccount;
  chainId: string;
  approve: DemoApproval;
  onAccountChange?: () => void;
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
        if (!await this.options.approve('Review access context', details)) {
          throw new Error('Rejected by user');
        }
        return { cid, accepted: true };
      }
      case 'personal_sign': {
        const message = String(params[0] ?? '');
        if (!await this.options.approve('Sign message', message)) throw new Error('Rejected by user');
        return account.personalSign(message);
      }
      case 'eth_signTypedData_v4': {
        if (!await this.options.approve('Sign typed data', JSON.stringify(params[1], null, 2))) {
          throw new Error('Rejected by user');
        }
        return account.signTypedData(params[1]);
      }
      case 'eth_sendTransaction': {
        const transaction = object(params[0]);
        if (!await this.options.approve('Send transaction', JSON.stringify(transaction, null, 2))) {
          throw new Error('Rejected by user');
        }
        const hash = account.sendTransaction(transaction);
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
