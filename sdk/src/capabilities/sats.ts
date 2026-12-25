import type { Requester } from 'dapp-connect/shared';

/**
 * `pay.*` capability namespace for sats/payment requests.
 * This is an DappConnect application capability, not NIP-47/NWC wire format.
 */
export const PAY_METHODS = ['pay.request', 'pay.status'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

const MAX_SATS = 21_000_000 * 100_000_000;
const MAX_MEMO_LENGTH = 280;
const MAX_ID_LENGTH = 128;

export interface PayRequestInput {
  amountSats: number;
  memo?: string;
  expiry?: number;
}

export class Sats {
  constructor(readonly requester: Requester) {}

  requestPayment(input: PayRequestInput): Promise<unknown> {
    const { amountSats, memo, expiry } = input;
    if (!Number.isSafeInteger(amountSats) || amountSats < 1 || amountSats > MAX_SATS) {
      throw new Error('Payment amount is invalid');
    }
    if (memo !== undefined && (typeof memo !== 'string' || memo.length > MAX_MEMO_LENGTH)) {
      throw new Error('Payment memo is invalid');
    }
    if (expiry !== undefined && (!Number.isSafeInteger(expiry) || expiry < 0)) {
      throw new Error('Payment expiry is invalid');
    }
    return this.requester.request({
      method: 'pay.request',
      params: [{ amountSats, ...(memo ? { memo } : {}), ...(expiry !== undefined ? { expiry } : {}) }],
    });
  }

  status(id: string): Promise<unknown> {
    if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH) {
      throw new Error('Payment id is invalid');
    }
    return this.requester.request({ method: 'pay.status', params: [id] });
  }
}
