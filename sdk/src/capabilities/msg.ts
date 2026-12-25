import { utf8Size, type Requester } from 'dapp-connect/shared';

/**
 * `msg.*` capability namespace (pairwise application messaging).
 * Delivery, ordering, and storage are application policy.
 */
export const MSG_METHODS = ['msg.send', 'msg.inbox'] as const;
export type MsgMethod = (typeof MSG_METHODS)[number];

const MAX_BODY_BYTES = 8_192;
const MAX_TO_LENGTH = 256;

export interface MsgPayload {
  to: string;
  body: string;
  ts: number;
}

export class Msg {
  constructor(readonly requester: Requester) {}

  send(to: string, body: string): Promise<unknown> {
    if (typeof to !== 'string' || !to || to.length > MAX_TO_LENGTH ||
        typeof body !== 'string' || !body || utf8Size(body) > MAX_BODY_BYTES) {
      throw new Error('Message is invalid');
    }
    const payload: MsgPayload = { to, body, ts: Math.floor(Date.now() / 1_000) };
    return this.requester.request({ method: 'msg.send', params: [payload] });
  }
}
