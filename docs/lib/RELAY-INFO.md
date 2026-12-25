# `lib/relay-info` specification

Status: alpha. Normative for core-internal NIP-11 use.

## 1. Scope

Parse and fetch a relay's `application/nostr+json` metadata for transport
limits and policy. This module performs the only NIP-11 I/O in core; it MUST NOT
be re-exported as shared protocol state.

## 2. Fields

- Read `limitation.max_message_length`, `max_content_length`,
  `max_event_tags`, and `created_at_lower_limit` as positive/non-negative safe
  integers; ignore invalid individual values. NIP-11 does not disambiguate
  `created_at_lower_limit`, and relays have been observed to publish both
  absolute Unix timestamps and past-offset seconds; consumers apply the
  stricter reading as a compatibility heuristic, not a guarantee.
- Preserve `auth_required`, `payment_required`, `restricted_writes`, and sorted
  deduplicated `supported_nips`.
- Fetch with `Accept: application/nostr+json`, a bounded timeout (default 5 s),
  and abort on timeout.

## 3. Rules

- Invalid documents, limitations, or `supported_nips` arrays MUST throw.
- Core ERC-X merges advertised limits onto local defaults; NIP-46 treats
  unadvertised relays as imposing no client-side limit.
- Relay metadata is policy input, never authorization.

## 4. References

- NIP-11; `core/src/common/relay-info.ts`.
