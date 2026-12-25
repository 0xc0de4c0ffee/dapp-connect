import { EvmConnector, Rpc, type EvmRequestArguments } from '@dapp-connect/sdk/evm';
import type { DemoConfig } from './config.ts';

export interface VaultContext {
  cid: string;
  balance: string;
}

export interface VaultRequester {
  request(request: EvmRequestArguments): Promise<unknown>;
}

/** Ask the wallet to acknowledge the demo access manifest, then read the simulated vault balance. */
export async function requestVaultContext(
  requester: VaultRequester,
  config: Pick<DemoConfig, 'chainId' | 'chainNumber' | 'contract'>,
  account: string,
): Promise<VaultContext> {
  const abi = new EvmConnector(requester, config.chainId);
  const acknowledgement = await abi.announce({
    v: 1,
    chainId: config.chainId,
    contracts: [{
      address: config.contract,
      functions: [
        { signature: 'balanceOf(address)', kind: 'read', returns: 'uint256' },
        { signature: 'transfer(address,uint256)', kind: 'write' },
      ],
    }],
  });
  if (abi.acknowledged?.cid !== acknowledgement.cid) {
    throw new Error('Access manifest acknowledgement unavailable');
  }
  const reader = new Rpc(requester, config.chainId);
  const balance = await reader.call({
    contract: config.contract,
    function: 'balanceOf(address)',
    args: [account],
  }, 'uint256');
  return { cid: acknowledgement.cid, balance: String(balance) };
}
