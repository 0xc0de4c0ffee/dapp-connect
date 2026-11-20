import type { Requester } from 'dapp-connect/shared';

/**
 * `sign.*` capability namespace. Handlers/approval live in wallets/apps; this
 * helper only validates and sends the request over an agreed connection.
 */
export const SIGN_METHODS = ['sign.event', 'sign.evm_tx', 'sign.typed_data'] as const;
export type SignMethod = (typeof SIGN_METHODS)[number];

const MAX_SIGN_PAYLOAD_BYTES = 65_536;
const encoder = new TextEncoder();

function payload(value: unknown, label: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} is invalid`);
  }
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new Error(`${label} is not serializable`);
  }
  if (encoded === undefined || encoder.encode(encoded).byteLength > MAX_SIGN_PAYLOAD_BYTES) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

export class Sign {
  constructor(readonly requester: Requester) {}

  signEvent(template: unknown): Promise<unknown> {
    return this.requester.request({ method: 'sign.event', params: [payload(template, 'Event template')] });
  }

  signTransaction(transaction: unknown): Promise<unknown> {
    return this.requester.request({ method: 'sign.evm_tx', params: [payload(transaction, 'Transaction')] });
  }

  signTypedData(data: unknown): Promise<unknown> {
    return this.requester.request({ method: 'sign.typed_data', params: [payload(data, 'Typed data')] });
  }
}
