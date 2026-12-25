import {
  assertEvmAccounts, assertEvmChainId,
  emitDebug, type DebugHandler, type DebugValue, type EvmRequestArguments,
  type EvmRequestContext, type EvmRequester,
} from 'dapp-connect/shared';
import { decodeFunctionResult } from './abi-codec.ts';
import { EvmConnector, type EvmCall } from './connector.ts';

export interface EvmSimulationInput {
  kind: 'call' | 'estimate' | 'send';
  call: ReturnType<EvmConnector['encode']>;
}

export interface EvmSimulationResult {
  result?: unknown;
  gas?: string;
  hash?: string;
  logs?: unknown[];
  stateChanges?: unknown[];
}

/** Inject a local interpreter/simulator instead of proxying chain RPC. */
export interface EvmSimulator {
  simulate(input: EvmSimulationInput): Promise<EvmSimulationResult>;
}

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const RPC_METHODS = {
  call: 'eth_call',
  estimateGas: 'eth_estimateGas',
  sendTransaction: 'eth_sendTransaction',
} as const;

/**
 * Opt-in app/transport RPC adapter. Chain/account/call/transaction methods are
 * deliberately separate from `EvmConnector`, which owns ABI context and signing.
 */
export class Rpc {
  readonly #connector: EvmConnector;
  constructor(
    readonly requester: EvmRequester,
    readonly chainId?: string,
    readonly simulator?: EvmSimulator,
    readonly debug?: DebugHandler,
  ) {
    this.#connector = new EvmConnector(requester, chainId);
  }

  async chainIdValue(): Promise<string> {
    return this.#operation('eth_chainId', async () =>
      assertEvmChainId(await this.requester.request({ method: 'eth_chainId' })));
  }

  async accounts(): Promise<string[]> {
    return this.#operation('eth_accounts', async () =>
      assertEvmAccounts(await this.requester.request({ method: 'eth_accounts' })),
    (result) => ({ accounts: result.length }));
  }

  async call(call: EvmCall, returns?: string): Promise<unknown> {
    const encoded = this.#connector.encode(call);
    let simulated = false;
    return this.#operation(RPC_METHODS.call, async () => {
      const simulation = await this.simulator?.simulate({ kind: 'call', call: encoded });
      simulated = simulation?.result !== undefined;
      const chain = encoded.chainId === undefined
        ? undefined
        : assertEvmChainId(encoded.chainId) as `0x${string}`;
      const result = simulated ? simulation!.result : await this.requester.request({
        method: RPC_METHODS.call,
        params: [{
          ...(encoded.from !== undefined ? { from: encoded.from } : {}),
          to: encoded.contract,
          data: encoded.data,
          ...(encoded.value !== undefined ? { value: encoded.value } : {}),
        }, 'latest'],
      }, chain === undefined ? undefined : { chainId: chain });
      if (returns === undefined) return result;
      if (typeof result !== 'string') throw new Error('EVM call result is invalid');
      return decodeFunctionResult(returns, result);
    }, () => ({ simulated }));
  }

  async estimateGas(call: EvmCall): Promise<string> {
    const encoded = this.#connector.encode(call);
    let simulated = false;
    return this.#operation(RPC_METHODS.estimateGas, async () => {
      const simulation = await this.simulator?.simulate({ kind: 'estimate', call: encoded });
      if (simulation?.gas !== undefined) {
        simulated = true;
        if (!QUANTITY.test(simulation.gas)) throw new Error('EVM estimate is invalid');
        return simulation.gas;
      }
      const chain = encoded.chainId === undefined
        ? undefined
        : assertEvmChainId(encoded.chainId) as `0x${string}`;
      const result = await this.requester.request({
        method: RPC_METHODS.estimateGas, params: [this.#tx(encoded)],
      }, chain === undefined ? undefined : { chainId: chain });
      const gas = result && typeof result === 'object' && !Array.isArray(result)
        ? (result as Record<string, unknown>).gas
        : result;
      if (typeof gas !== 'string' || !QUANTITY.test(gas)) throw new Error('EVM estimate is invalid');
      return gas;
    }, () => ({ simulated }));
  }

  async sendTransaction(call: EvmCall): Promise<string> {
    const encoded = this.#connector.encode(call);
    let simulated = false;
    return this.#operation(RPC_METHODS.sendTransaction, async () => {
      const simulation = await this.simulator?.simulate({ kind: 'send', call: encoded });
      if (simulation?.hash !== undefined) {
        simulated = true;
        if (!HASH.test(simulation.hash)) throw new Error('EVM send result is invalid');
        return simulation.hash;
      }
      const chain = encoded.chainId === undefined
        ? undefined
        : assertEvmChainId(encoded.chainId) as `0x${string}`;
      const result = await this.requester.request({
        method: RPC_METHODS.sendTransaction, params: [this.#tx(encoded)],
      }, chain === undefined ? undefined : { chainId: chain });
      const hash = result && typeof result === 'object' && !Array.isArray(result)
        ? (result as Record<string, unknown>).hash
        : result;
      if (typeof hash !== 'string' || !HASH.test(hash)) throw new Error('EVM send result is invalid');
      return hash;
    }, () => ({ simulated }));
  }

  request(request: EvmRequestArguments, context?: EvmRequestContext): Promise<unknown> {
    return this.#operation(request.method, () => this.requester.request(request, context));
  }

  async #operation<T>(
    method: string,
    action: () => Promise<T>,
    details?: (result: T) => Record<string, DebugValue>,
  ): Promise<T> {
    emitDebug(this.debug, 'evm.rpc', 'request_started', { method });
    try {
      const result = await action();
      emitDebug(this.debug, 'evm.rpc', 'request_succeeded', {
        method, ...(details?.(result) ?? {}),
      }, 'info');
      return result;
    } catch (error) {
      emitDebug(this.debug, 'evm.rpc', 'request_failed', {
        method, reason: error instanceof Error ? error.name : 'unknown',
      }, 'warn');
      throw error;
    }
  }

  #tx(encoded: ReturnType<EvmConnector['encode']>): Record<string, unknown> {
    // Chain context belongs to the request envelope, not the EIP-1474 object.
    return {
      ...(encoded.from !== undefined ? { from: encoded.from } : {}),
      to: encoded.contract,
      data: encoded.data,
      ...(encoded.value !== undefined ? { value: encoded.value } : {}),
    };
  }
}
