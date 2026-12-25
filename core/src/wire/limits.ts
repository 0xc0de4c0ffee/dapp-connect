/** Protocol-neutral relay event limits and strictest-merge helpers. */

import type { RelayInfo } from '../common/relay-info.ts';
import { MAX_PAST_SECONDS } from './types.ts';

export interface RelayLimits {
  maxMessageBytes: number;
  maxContentChars: number;
  maxEventTags: number;
  /** Largest past offset advertised by a relay for `created_at`. */
  maxPastSeconds: number;
}

export const DEFAULT_LIMITS: RelayLimits = Object.freeze({
  maxMessageBytes: 65_536,
  maxContentChars: 32_768,
  maxEventTags: 32,
  maxPastSeconds: MAX_PAST_SECONDS,
});

export function mergeRelayLimits(
  infos: readonly RelayInfo[],
  defaults: RelayLimits = DEFAULT_LIMITS,
  now = Math.floor(Date.now() / 1_000),
): RelayLimits {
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
