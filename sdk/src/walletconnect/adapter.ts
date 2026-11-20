import type { EvmRequester } from 'dapp-connect/shared';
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

const encoder = new TextEncoder();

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
      if (encoder.encode(encoded).byteLength > MAX_WC_MESSAGE_BYTES) {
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
      return { jsonrpc: '2.0', id: request.id, result: await this.requester.request(request.params.request) };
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
