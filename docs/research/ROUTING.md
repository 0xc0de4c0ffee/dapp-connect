# Per-message recipient routing (research, separate from chunking)

No new recipient keys, ECDH scheme, HKDF, or private inbox exist in current core
or the draft. The selected envelope encrypts to the peer's ephemeral pairwise
key with the standard `p` tag. A relay can still observe `p`, timing, size,
relay choice, and possibly NIP-42 identity; changing `p` is not anonymity.

## If a fresh inbox is required

Use an independently random receiver key per byte sequence or bounded exchange,
not a deterministic tweak of the session secret:

1. Receiver creates fresh secp256k1 secret `r` and public `R`; neither is an EVM
   account key. It subscribes to `#p=R` on the existing relay intersection and
   checks NIP-42 read access.
2. Receiver sends `R` in an authenticated, encrypted readiness ACK bound to the
   call, transfer, deadline, and verified peer.
3. Sender checks that binding before publishing. It uses the session envelope
   and sender transport key; NIP-44 supplies the specified ECDH/HKDF/encryption.
4. Verify the full message and binding after all parts. Erase `r` and release
   the extra subscription on success, expiry, reconnect, or close.

The data hash is an integrity commitment, not an ECDH salt. New routing needs
its own advertised, selected wire version; failure must not fall back to the
session `p`. Hostile relay read policy can make the mode unusable.

## Why a sender-known tweak is unsafe

With session keys `a,A` and receiver `d,P`, both sides can compute
`S=x(aP)=x(dA)`. If the sender derives `Q=P+tG`, the receiver computes
`q=d+t mod n`; disclosing `q` reveals `d=q-t mod n`, exposing the session key.
Extra salt, data hashing, or sender ephemeral ECDH does not repair that algebra.
A separately provisioned base key isolates the session key but still exposes
that base if one derived key leaks.

Prefer fresh independent receiver keys with an authenticated exchange, or keep
the session `p`. No routing experiment authorizes wallet actions.
