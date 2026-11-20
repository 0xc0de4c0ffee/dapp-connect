import { finalizeEvent, getPublicKey, type EventTemplate } from 'nostr-tools';
import type { EvmRequestArguments } from 'dapp-connect';
import type { NostrConnectPeer } from '@dapp-connect/sdk/nostrconnect';
import { handle } from '@dapp-connect/sdk';
import { manifestCid, type EvmAccessManifest, type ErcXDappConnectWallet } from '@dapp-connect/sdk/evm';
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

/** One application-owned capability implementation shared by NIP-46, ERC-X, and WC. */
export class DemoWalletCapabilities {
  constructor(readonly options: DemoWalletCapabilitiesOptions) {}

  async request(request: EvmRequestArguments): Promise<unknown> {
    const account = this.options.account();
    const params = values(request.params);
    switch (request.method) {
      case 'eth_chainId': return this.options.chainId;
      case 'eth_accounts': return [account.address];
      case 'eth_call': return account.call(String(object(params[0]).data ?? '0x'));
      case 'eth_estimateGas': return account.estimateGas(object(params[0]));
      case 'evm_manifest': {
        const manifest = object(params[0]).manifest as EvmAccessManifest | undefined;
        if (!manifest) throw new Error('EVM manifest is required');
        return { cid: manifestCid(manifest), accepted: true };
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
      endpoint.handleEvm(method, (params) => this.request({ method, params }));
    }
  }

  bind(peer: NostrConnectPeer, accountSecretKey: Uint8Array): void {
    for (const method of DEMO_EVM_METHODS) {
      handle(peer, method, (params) => this.request({ method, params }));
    }
    peer.handle('get_public_key', () => getPublicKey(accountSecretKey));
    peer.handle('sign_event', async ([template]) => {
      if (!template) throw new Error('Missing event template');
      const event = JSON.parse(template) as EventTemplate;
      if (!await this.options.approve('Sign Nostr event', event.content || JSON.stringify(event, null, 2))) {
        throw new Error('Rejected by user');
      }
      return JSON.stringify(finalizeEvent(event, accountSecretKey));
    });
  }
}
