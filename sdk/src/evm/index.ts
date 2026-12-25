export * from './abi-types.ts';
export * from './abi-codec.ts';
export * from './manifest.ts';
export * from './fetch.ts';
export * from './proxy.ts';
export * from './domain.ts';
export * from './connector.ts';
export * from './metadata.ts';
export { DappConnect } from './dapp.ts';
export type { DappConnectOptions } from './dapp.ts';
export { DappConnectWallet } from './wallet.ts';
export type { DappConnectWalletOptions } from './wallet.ts';
export { ErcXDappConnect, ErcXDappConnectWallet, ercXEvmHandler } from './ercx.ts';
export type { ErcXEndpoint, ErcXDappConnectOptions } from './ercx.ts';
export { accounts, chainId, handle, request, type EvmHandlerEndpoint } from './peer.ts';
export { Rpc, type EvmSimulationInput, type EvmSimulationResult, type EvmSimulator } from './rpc.ts';

export {
  assertEvmAccounts, assertEvmChainId, decodeEvmParams, decodeEvmResult,
  encodeEvmParams, encodeEvmResult, parseEvmRequest,
} from 'dapp-connect/shared';
export type {
  EvmAccounts, EvmHandler, EvmHandlerContext, EvmProviderError, EvmRequestArguments,
  EvmRequestContext, EvmRequester,
} from 'dapp-connect/shared';
export { MAX_RETENTION_SECONDS } from 'dapp-connect/ercx';
export type { SessionState } from 'dapp-connect/ercx';
