# Per-message inbox research

Status: informative and deferred. [Dapp Connect](../DAPP-CONNECT.md) uses one
pairwise recipient `p` per key epoch and defines no additional inbox or private
relay. Public relays observe recipient, time, size, and relay choice; NIP-42
authentication may identify a subscriber.

A per-message inbox would require a fresh receiver key pair `(r, R)` unrelated
to account and session keys. The receiver advertises `#p = R` on agreed relays
and returns `R` in an authenticated encrypted acknowledgement bound to the
transfer, call, and deadline. The sender verifies the binding and encrypts to
`R` with NIP-44. Both sides discard staging and subscriptions and erase `r` at
completion, expiry, reconnect, or close. The mode requires explicit versioning
and selection and does not reuse session `p` after relay-auth failure.

A sender-known tweak of the session key is unsafe: for receiver `(d, P)` and
`Q = P + tG`, `q = d + t mod n`, so disclosure of `q` and `t` reveals `d`.
Hashing or HKDF does not change that relationship. The mode is unimplemented
and grants no wallet permission.
