# Per-message inbox (deferred research)

The [session draft](../DAPP-CONNECT.md) uses one pairwise recipient `p` per key epoch; it defines no additional inbox, routing version, or private relay. Public relays still see `p`, time, size and relay choice; NIP-42 authentication can identify a subscriber.

A future independent inbox would require: (1) receiver generates random secp256k1 `(r,R)` unrelated to account/session keys and readies `#p=R` on the agreed relays; (2) receiver returns `R` in an authenticated encrypted ACK bound to transfer, call and deadline; (3) sender verifies the binding and encrypts to `R` with NIP-44; (4) both discard staging/subscriptions and erase `r` at completion, expiry, reconnect or close. It needs explicit selection/versioning and cannot fall back to session `p` on relay-auth failure.

Do not derive `R` by sender-known tweak of the session key: for receiver `(d,P)` and `Q=P+tG`, `q=d+t mod n`, so exposure of `q` and `t` reveals `d=q-t mod n`. Extra hashing/HKDF does not change that algebra. A separately provisioned base key isolates the session but has the same derived-key leakage risk. Data hashes commit integrity, not a new shared ECDH secret. This mode is unimplemented and grants no wallet permission.
