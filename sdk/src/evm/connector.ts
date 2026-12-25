import { assertEvmChainId, utf8Size, type Requester } from 'dapp-connect/shared';
import { parseCid } from '../ipld/cid.ts';
import { argsHash, encodeFunctionCall } from './abi-codec.ts';
import {
  manifestCid,
  parseAccessManifest,
  selectorOf,
  type EvmAccessManifest,
} from './manifest.ts';

/**
 * Base ABI-level EVM helper: manifest context, calldata, review binding, and
 * typed-data signing. Chain/account/call/transaction RPC belongs to an opt-in
 * adapter such as the SDK `Rpc`, not this ABI layer.
 */
export const EVM_METHODS = {
  manifest: 'evm_manifest',
  signTypedData: 'eth_signTypedData_v4',
} as const;

export interface EvmCall {
  /** Contract address. */
  contract: string;
  /** Canonical function signature, e.g. `transfer(address,uint256)`. */
  function: string;
  args?: readonly unknown[];
  value?: string;
  from?: string;
  chainId?: string;
}

/** Call with locally computed calldata and argument hash. */
export interface EvmCallData extends EvmCall {
  selector: string;
  data: string;
  argsHash: string;
}

export interface EvmEstimate {
  gas: string;
  gasUsed?: string;
  revert?: string;
  decoded?: unknown;
}

export interface EvmManifestAck {
  cid: string;
  accepted: boolean;
}

/** EIP-712 review struct a wallet signs for a write (never a bare hash). */
export interface EvmWriteBinding {
  chainId: string;
  verifyingContract: string;
  selector: string;
  argsHash: string;
  value: string;
  nonce: number;
  deadline: number;
  manifestCid: string;
}

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE = /^[A-Za-z_][A-Za-z0-9_]*\([A-Za-z0-9_[\],()]*\)$/;
const MAX_ARGS_BYTES = 65_536;
const MAX_MANIFEST_BYTES = 262_144;

function jsonBytes(value: unknown, label: string): number {
  let encoded: string | undefined;
  try {
    // ABI arguments may be bigint; JSON has no bigint literal.
    encoded = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'bigint' ? item.toString() : item);
  } catch {
    throw new Error(`${label} is not serializable`);
  }
  if (encoded === undefined) throw new Error(`${label} is invalid`);
  return utf8Size(encoded);
}

function callParams(call: EvmCall, chainId?: string): EvmCallData {
  if (typeof call.contract !== 'string' || !ADDRESS.test(call.contract)) {
    throw new Error('EVM call contract is invalid');
  }
  if (typeof call.function !== 'string' || !SIGNATURE.test(call.function)) {
    throw new Error('EVM call function is invalid');
  }
  if (call.args !== undefined && (!Array.isArray(call.args) ||
      jsonBytes(call.args, 'EVM call args') > MAX_ARGS_BYTES)) {
    throw new Error('EVM call args are invalid');
  }
  if (call.value !== undefined && (typeof call.value !== 'string' || !QUANTITY.test(call.value))) {
    throw new Error('EVM call value is invalid');
  }
  if (call.from !== undefined && (typeof call.from !== 'string' || !ADDRESS.test(call.from))) {
    throw new Error('EVM call from is invalid');
  }
  if (call.chainId !== undefined) {
    assertEvmChainId(call.chainId);
    if (chainId !== undefined && call.chainId !== chainId) throw new Error('EVM chain does not match');
  }
  const args = call.args ?? [];
  return {
    ...call,
    selector: selectorOf(call.function),
    data: encodeFunctionCall(call.function, args),
    argsHash: argsHash(call.function, args),
  };
}

export class EvmConnector {
  #acknowledged: EvmManifestAck | undefined;

  constructor(
    readonly requester: Requester,
    readonly chainId?: string,
  ) {
    if (chainId !== undefined) assertEvmChainId(chainId);
  }

  /** Last accepted access-manifest acknowledgement, retained for host policy only. */
  get acknowledged(): EvmManifestAck | undefined {
    return this.#acknowledged === undefined ? undefined : { ...this.#acknowledged };
  }

  /** Dapp → wallet: provide the manifest/ABI context; both ack the same CID. */
  async announce(manifest: EvmAccessManifest): Promise<EvmManifestAck> {
    this.#acknowledged = undefined;
    const normalized = parseAccessManifest(manifest);
    if (this.chainId !== undefined && normalized.chainId !== this.chainId) {
      throw new Error('EVM chain does not match');
    }
    if (jsonBytes(normalized, 'EVM manifest') > MAX_MANIFEST_BYTES) {
      throw new Error('EVM manifest is too large');
    }
    const cid = manifestCid(normalized);
    const ack = await this.requester.request({
      method: EVM_METHODS.manifest, params: { manifest: normalized },
    }) as EvmManifestAck;
    if (!ack || typeof ack !== 'object' || ack.cid !== cid || ack.accepted !== true) {
      throw new Error('EVM manifest was not accepted');
    }
    this.#acknowledged = { cid: ack.cid, accepted: true };
    return { ...this.#acknowledged };
  }

  /** Compute selector, calldata, and argsHash locally (no wire call). */
  encode(call: EvmCall): EvmCallData {
    return callParams(call, this.chainId);
  }

  /** Standard `eth_signTypedData_v4`. */
  async signTypedData(address: string, payload: unknown): Promise<unknown> {
    if (typeof address !== 'string' || !ADDRESS.test(address)) throw new Error('EVM address is invalid');
    if (!payload || typeof payload !== 'object') throw new Error('Typed data is invalid');
    if (jsonBytes(payload, 'Typed data') > MAX_ARGS_BYTES) throw new Error('Typed data is invalid');
    return this.requester.request({
      method: EVM_METHODS.signTypedData, params: [address, payload as object],
    });
  }

  /** Build the EIP-712 review struct for a write. */
  binding(call: EvmCall, manifestCid: string, nonce: number, deadline: number): EvmWriteBinding {
    try {
      parseCid(manifestCid);
    } catch {
      throw new Error('EVM manifest CID is invalid');
    }
    if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error('EVM nonce is invalid');
    if (!Number.isSafeInteger(deadline) || deadline < 0) throw new Error('EVM deadline is invalid');
    const encoded = callParams(call, this.chainId);
    const chainId = call.chainId ?? this.chainId;
    if (chainId === undefined) throw new Error('EVM chain ID is required');
    return {
      chainId,
      verifyingContract: encoded.contract,
      selector: encoded.selector,
      argsHash: encoded.argsHash,
      value: encoded.value ?? '0x0',
      nonce,
      deadline,
      manifestCid,
    };
  }
}
