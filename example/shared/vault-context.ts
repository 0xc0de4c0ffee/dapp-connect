import { EvmConnector, Rpc } from '@dapp-connect/sdk/evm';
import type { DemoConfig } from './config.ts';

export interface VaultContext {
  cid: string;
  balance: string;
}

/** Ask the wallet to acknowledge the demo access manifest, then read the simulated vault balance. */
export async function requestVaultContext(
  requester: { request(request: Parameters<Rpc['request']>[0] | any): Promise<unknown> },
  config: Pick<DemoConfig, 'chainId' | 'chainNumber' | 'contract'>,
  account: string,
): Promise<VaultContext> {
  const abi = new EvmConnector(requester as never, config.chainId);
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
  const reader = new Rpc(requester as never, config.chainId);
  const balance = await reader.call({
    contract: config.contract,
    function: 'balanceOf(address)',
    args: [account],
  }, 'uint256');
  return { cid: acknowledgement.cid, balance: String(balance) };
}
