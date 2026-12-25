# Relay info (NIP-11)

Status: alpha. Normative for core NIP-11 handling.

## Scope

Parse and fetch relay `application/nostr+json` metadata for transport limits
and policy. Core uses this module through `dapp-connect/relay-info`; the parser
is not exported as shared protocol state.

## Fields

- `limitation.max_message_length`, `max_content_length`, `max_event_tags`, and
  `created_at_lower_limit` are read as safe integers; invalid individual values
  are ignored.
- `created_at_lower_limit` may encode an absolute timestamp or a past-offset
  duration. Consumers apply the stricter interpretation as a compatibility
  heuristic.
- Preserve `auth_required`, `payment_required`, `restricted_writes`, and sorted
  distinct `supported_nips`.
- Fetch with `Accept: application/nostr+json`, a 5-second default timeout, and a
  bounded response body (`65,536` bytes max; rejects oversized or invalid JSON
  before parsing).

## Rules

Invalid documents, limitation objects, or `supported_nips` arrays throw. Core
ERC-X merges advertised limits onto local defaults; NIP-46 treats unadvertised
relays as imposing no client-side limit. Relay metadata is policy input, never
authorization.
