import type { NostrConnectPeer } from '@dapp-connect/sdk/nostrconnect';
import {
  assertEvmAccounts, assertEvmChainId, decodeEvmParams, decodeEvmResult,
  encodeEvmParams, encodeEvmResult, parseEvmRequest,
  type EvmHandler, type EvmRequestArguments,
} from 'dapp-connect/shared';

/** Minimal handler surface shared by the client/remote-signer peer types. */
export interface EvmHandlerEndpoint {
  handle(
    method: string,
    handler: (params: string[], context: { id: string }) => string | Promise<string>,
  ): void;
}

/** UI/application helper; the core peer owns the connection and RPC. */
export function handle(peer: EvmHandlerEndpoint, method: string, handler: EvmHandler): void {
  const validated = parseEvmRequest({ method });
  peer.handle(validated.method, async (params, context) => {
    if (params.length !== 1) throw new Error('EVM request must contain one JSON params value');
    const result = await handler(decodeEvmParams(params[0]), { ...context, method: validated.method });
    return encodeEvmResult(result);
  });
}

export async function request(peer: NostrConnectPeer, raw: EvmRequestArguments): Promise<unknown> {
  const request = parseEvmRequest(raw);
  return decodeEvmResult(await peer.request(request.method, [encodeEvmParams(request.params)]));
}

export async function accounts(peer: NostrConnectPeer): Promise<string[]> {
  return assertEvmAccounts(await request(peer, { method: 'eth_accounts' }));
}

export async function chainId(peer: NostrConnectPeer): Promise<string> {
  return assertEvmChainId(await request(peer, { method: 'eth_chainId' }));
}
