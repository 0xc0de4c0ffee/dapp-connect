# `lib/pool` specification

Status: alpha. Normative.

## 1. Scope

Shared relay pool for Nostr connections. Connections with the same known auth
identity MUST share one `SimplePool`; distinct identities MUST use separate
pools because `nostr-tools` caches one NIP-42 AUTH per relay socket. When an
application `authSigner` uses a key that cannot be derived from the transport
key, the connection uses a private scope. This module knows relays and
auth-identity scopes only.

## 2. Model

- `RelayPool` wraps one `SimplePool` per auth identity and maintains a reference
  count per relay within that identity.
- `RelayScope` (co-located in `common/pool.ts`) is the per-connection
  composition wrapper: transports retain and release through it instead of
  duplicating pool/auth bookkeeping.
- `lease(relays)` acquires an independent reference-counted lease for a
  subscription under the active auth identity; `setAuthKey(authKey)` rotates the
  primary identity (e.g. ERC-X transport key rotation) while open subscription
  leases release the identity and relays they were opened with. The new
  identity's references are acquired before the switch commits, so a pool-cap
  failure leaves the old identity owning its relays and `close()` consistent.
- `retain([relay], authKey)` increments; `release([relay], authKey)` decrements
  and closes the relay only at zero. The default identity is `''`.
- An application `authSigner` is not derivable from the transport key, so
  connections using one receive a private pool scope instead of sharing.
- `poolFor(authKey)` returns the identity-scoped `SimplePool`.
- `relays()` returns the sorted distinct set held by at least one connection.
- `close()` releases everything and clears counts.
- `sharedRelayPool()` returns the process-wide pool (lazily created);
  `closeSharedRelayPool()` closes and drops it.
- `subscribeRelays()` (contract version 1) is the per-relay admission seam:
  it subscribes through `ensureRelay` when available, exposes NIP-67 EOSE
  hints and per-relay CLOSED reasons, and retries an initial NIP-42
  `auth-required:` close through the supplied signer. Pools without per-relay
  APIs are adapted from aggregate callbacks.

## 3. Connection lifecycle

- `NostrConnection` retains its initial relays at construction.
- `setRelays` (pointer or `switch_relays`) retains additions immediately and
  schedules removals after the 5-second RPC overlap window; re-adding a relay
  before the timer cancels the release without double-counting.
- `close()` clears timers and releases every retained relay.

## 4. Limits

- `maxRelays` (default 64) bounds distinct auth-identity/relay pairs and MUST
  reject additions transactionally: a rejected retain leaves counts unchanged.
- Protocol transports normalize and deduplicate relay URLs before retaining them;
  the pool only counts the normalized URLs it receives.

## 5. Security

- The pool MUST NOT store messages, keys, or session state; it is a socket
  registry only.
- Relay selection is not trust: relays remain unauthenticated transport.
- `nostr-tools` caches one NIP-42 AUTH per relay connection. The pool isolates
  sockets by auth identity so distinct identities never share an AUTH scope.

## 6. Open items

- Health/backoff metrics per relay are not exposed yet.
- Optional dedup of subscriptions across sessions is not implemented.

## 7. References

- nostr-tools `SimplePool`; NIP-01 relay model.
