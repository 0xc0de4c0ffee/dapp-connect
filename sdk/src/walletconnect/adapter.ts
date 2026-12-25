import { utf8Size, type EvmRequester } from 'dapp-connect/shared';
import { parseEvmCaip2 } from './caip.ts';
import { MAX_WC_MESSAGE_BYTES } from './constants.ts';
import { decodeWcEnvelope, encodeWcEnvelope } from './crypto.ts';
import {
  forwardError,
  parseSessionRequest,
  rpcId,
  type WcJsonRpcFailure,
  type WcJsonRpcRequest,
  type WcJsonRpcResponse,
  type WcSessionRequestParams,
} from './rpc.ts';

function validRequestExpiry(expiry: number): boolean {
  const now = Math.floor(Date.now() / 1_000);
  return expiry >= now + 300 && expiry <= now + 604_800;
}

/**
 * Explicit WC Sign-to-EVM bridge. It validates a WC EVM session request, forwards
 * only the nested Ethereum provider request, and preserves application error codes. It owns
 * no NIP-46 state and does not implement WC pairing/settlement.
 */
export class WalletConnect {
  constructor(readonly requester: EvmRequester) {}

  async forward(raw: unknown): Promise<WcJsonRpcResponse<unknown>> {
    let request: WcJsonRpcRequest<WcSessionRequestParams>;
    try {
      const encoded = JSON.stringify(raw);
      if (encoded === undefined) throw new Error('WalletConnect request is invalid');
      if (utf8Size(encoded) > MAX_WC_MESSAGE_BYTES) {
        throw new Error('WalletConnect request is too large');
      }
      request = parseSessionRequest(raw);
    } catch (error) {
      return {
        jsonrpc: '2.0', id: rpcId(raw),
        error: {
          code: -32602,
          message: error instanceof Error ? error.message : 'WalletConnect request is invalid',
        },
      };
    }
    try {
      const { expiry, ...nested } = request.params.request;
      if (expiry !== undefined && !validRequestExpiry(expiry)) {
        throw new Error('WalletConnect request expiry is invalid');
      }
      const chainId = parseEvmCaip2(request.params.chainId);
      // Hosts that implement the optional chain context bind the request to this EVM chain.
      return {
        jsonrpc: '2.0', id: request.id,
        result: await this.requester.request(nested, { chainId }),
      };
    } catch (error) {
      return { jsonrpc: '2.0', id: request.id, error: forwardError(error) };
    }
  }

  /**
   * Decode an already-established WC session envelope, forward the request, and
   * encrypt the response with the same symmetric key. Pairing/settlement and relay
   * delivery remain application-owned.
   */
  async handleEncoded(encoded: string, symKey: string): Promise<string> {
    const raw: unknown = JSON.parse(decodeWcEnvelope(encoded, symKey));
    const response = await this.forward(raw);
    return encodeWcEnvelope(JSON.stringify(response), symKey);
  }
}
