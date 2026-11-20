/** ERC-X-specific channel capabilities layered over the generic connection contract. */

import type { ConnectionChannel } from '../common/contracts.ts';
import type { ErcXEnvelope, ErcXRetention } from './types.ts';

export interface ErcXChannel extends ConnectionChannel {
  /** Size-check a candidate without publishing; required for adaptive payload parts. */
  canSend?(recipient: string, plaintext: string, relays?: string[]): Promise<boolean>;
  /** Optional envelope switch; applied before subscribing. */
  setEnvelope?(envelope: ErcXEnvelope, retention?: ErcXRetention): void;
  /** Optional ERC-X reconnect support; apply() activates the fresh transport key. */
  createRotation?(): { publicKey: string; apply(): void };
}
