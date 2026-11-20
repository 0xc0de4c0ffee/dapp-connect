/** ERC-X NIP-11 defaults and limit merge. */

import {
  fetchRelayInfo, relayInfoUrl, type RelayInfo,
} from '../common/relay-info.ts';
import { ERC_X_MAX_PAST_SECONDS } from './types.ts';

export type ErcXRelayInfo = RelayInfo;

export interface ErcXRelayLimits {
  maxMessageBytes: number;
  maxContentChars: number;
  maxEventTags: number;
  /** Largest past offset advertised by a relay for `created_at`. */
  maxPastSeconds: number;
}

export const ERC_X_DEFAULT_LIMITS: ErcXRelayLimits = Object.freeze({
  maxMessageBytes: 65_536,
  maxContentChars: 32_768,
  maxEventTags: 32,
  maxPastSeconds: ERC_X_MAX_PAST_SECONDS,
});

export const ercXRelayInfoUrl = relayInfoUrl;
export const fetchErcXRelayInfo = fetchRelayInfo;
export { parseRelayInfo as parseErcXRelayInfo } from '../common/relay-info.ts';

export function mergeErcXRelayLimits(
  infos: readonly ErcXRelayInfo[],
  defaults: ErcXRelayLimits = ERC_X_DEFAULT_LIMITS,
  now = Math.floor(Date.now() / 1_000),
): ErcXRelayLimits {
  const limits = { ...defaults };
  for (const info of infos) {
    if (info.max_message_length !== undefined) {
      limits.maxMessageBytes = Math.min(limits.maxMessageBytes, info.max_message_length);
    }
    if (info.max_content_length !== undefined) {
      limits.maxContentChars = Math.min(limits.maxContentChars, info.max_content_length);
    }
    if (info.max_event_tags !== undefined) {
      limits.maxEventTags = Math.min(limits.maxEventTags, info.max_event_tags);
    }
    // NIP-11 does not disambiguate this field: relays and libraries publish
    // both absolute Unix timestamps and past-offset seconds under the same
    // name. Apply the stricter of the two readings so neither rejects the
    // randomized envelope timestamp; `0` is treated as "no lower bound".
    if (info.created_at_lower_limit !== undefined && info.created_at_lower_limit > 0) {
      limits.maxPastSeconds = Math.min(
        limits.maxPastSeconds,
        Math.max(0, now - info.created_at_lower_limit),
        info.created_at_lower_limit,
      );
    }
  }
  return limits;
}
