# Relay pool and subscription specification

Status: alpha. Normative for `core/src/common/pool.ts` and
`core/src/common/relay-subscription.ts`.

## Scope

The pool shares `SimplePool` instances by NIP-42 auth identity. `nostr-tools`
caches one AUTH state per relay socket, so distinct identities use separate
pools. Application `authSigner` connections use a private scope.

## RelayPool and RelayScope

- `RelayPool` owns one `SimplePool` per auth identity and reference counts per
  relay within that identity.
- `RelayScope` composes per-connection retention. `lease(relays)` acquires a
  reference-counted subscription lease under the active auth identity.
- `setAuthKey(authKey)` rotates the primary identity while open leases continue
  to hold their original identity and relays. The replacement identity is
  acquired before the switch commits.
- `retain` and `release` update counts for a relay and identity; a relay pool
  closes at count zero. The default identity is `''`.
- `relays()` returns sorted distinct retained relays. `close()` releases the
  scope.
- `sharedRelayPool()` returns a process-wide pool; `closeSharedRelayPool()`
  closes it.

`subscribeRelays()` (contract version 1) is the per-relay admission seam. It
uses `ensureRelay` when available, exposes NIP-67 EOSE hints and per-relay
CLOSED reasons, retries an initial NIP-42 `auth-required:` close through the
supplied signer, and adapts aggregate callbacks for pools without per-relay
APIs.

## Connection lifecycle

`NostrConnection` retains initial relays at construction. Relay-switch updates
retain additions immediately and release removals after the 5-second overlap
window; re-adding a relay cancels the pending release. `close()` clears timers
and releases retained relays.

## Limits and security

- `maxRelays` defaults to 64 auth-identity/relay pairs. Additions are
  transactional: a rejected retain leaves counts unchanged.
- Transport layers normalize and deduplicate relay URLs before retention.
- The pool stores no messages, keys, or session state. Relay selection is
  transport configuration, not identity or approval.

## Open items

Relay health metrics and cross-session subscription dedupe are not implemented.
Transports keep a bounded per-connection publish cooldown; the pool itself does
not schedule retries.
