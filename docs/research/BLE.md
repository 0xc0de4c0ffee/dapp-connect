# BLE session transport (research)

Status: proposal for a **separate transport ERC**. It reuses the session
semantics and a `connect=v1`-style invitation, but defines its own closed
parameter set (`transport=ble`) and is not part of the
[session draft](../DAPP-CONNECT.md) or its relay envelopes. It is
unimplemented. The goal is the same QR-first pairing, dapp/browser to wallet,
with encrypted peer-to-peer messages over Bluetooth Low Energy instead of
relays.

Reuse the session semantics (request ids, controls, selection, close) by
reference. Do not fork them: this ERC should define discovery, GATT framing,
and the handshake only.

## Roles and the browser constraint

Web Bluetooth exposes a GATT **client**. A browser cannot advertise, host a GATT
server, or accept a connection, and the API exists only in Chromium-based
browsers on desktop and Android; Safari, Firefox, and iOS do not provide it
([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)).

| Peer | BLE role | Constraint |
|---|---|---|
| Browser dapp | central (GATT client) | Chromium only, secure context, user gesture, permission per origin |
| Native wallet | peripheral (GATT server) | must be foreground on iOS/Android |
| Native dapp | central or peripheral | desktop OS peripheral support varies |

Therefore the only browser-compatible flow is: dapp shows the QR, the wallet
scans it, the wallet advertises a per-session service, the browser connects as
central. A browser-to-browser flow is impossible without a native bridge.

## Discovery

The QR carries the same invitation fields plus a transport discriminator:

```text
dapp://<dapp-pubkey>?connect=v1&transport=ble
  &service=<128-bit-uuid>&secret=<hex64>&expiry=<unix>
```

`service` is derived, not random:
`u = HMAC-SHA256(secretBytes, "ercx-ble-service")[0..16]`, with the RFC 4122
version and variant bits set, rendered as a lowercase 128-bit UUID. Only the
wallet that scanned the QR can advertise it, so the browser can filter with
`requestDevice({ filters: [{ services: [service] }] })` and the chooser shows
one candidate. The UUID is public for the invitation's lifetime and must never
key encryption. Unlinkability across invitations holds only while each secret is
used once; the derivation input is the per-invitation secret that is also
visible in the QR.

The BLE ERC MUST define its own closed field set: the relay draft's
`connect=v1` parser rejects `transport`, so a BLE invitation is not accepted by
that parser and MUST NOT be offered to it. `expiry` is required and should be
short, because the invitation is only useful while both peers are online.

The wallet SHOULD also start advertising only while the user is in the pairing
flow, and stop on expiry, close, or failure. A QR shown on a shared screen is a
bearer capability: anyone who photographs it can race to claim the secret.

## Framing

One primary GATT service with two characteristics:

| Characteristic | Direction | Property |
|---|---|---|
| `tx` | central to peripheral | write without response (fallback: write) |
| `rx` | peripheral to central | notify |

Each message is one frame, fragmented only to the negotiated ATT payload
(MTU minus 3):

```text
version(1) | type(1) | flags(1) | reserved(1) | seq(4) | length(4) | ciphertext
```

`length` is the plaintext length; `ciphertext` is AEAD output with `seq` and the
handshake transcript as associated data. Reassembly MUST be bounded (for example
64 KiB per frame), and frames beyond the bound, out of window, duplicated, or
with a bad tag MUST be dropped without closing the session. Because
write-without-response and notifications can be lost under backpressure, the
receiver needs an application ACK or a bounded retransmit window; do not assume
GATT delivery is reliable.

ATT MTU is 23 bytes by default (20-byte payload); iOS commonly negotiates 185 and
Android up to 517, so frame sizing MUST use the negotiated value rather than a
constant. The 12-byte header plus the 16-byte AEAD tag needs at least a 29-byte
payload for one plaintext byte, so both peers MUST negotiate MTU 32 or higher
and abort if it stays below that. Connection intervals start at 7.5 ms; usable
throughput is roughly single-digit to tens of KiB/s depending on MTU, interval,
and platform, which is
enough for JSON-RPC but not for large payloads without the existing chunk
transfer.

## Secure channel

BLE link encryption is not E2EE. OS pairing may be Just Works, is not exposed by
Web Bluetooth, and protects only the link, not the endpoints. Require an
application-layer AEAD:

1. The QR authenticates the dapp's ephemeral public key `D` to the wallet and
   carries the one-time `secret`.
2. The wallet generates ephemeral `W`, sends `W` and an AEAD proof; both derive
   `HKDF(ECDH(W, D), secret, transcript)` with separate keys per direction.
3. The transcript binds version, both public keys, `service`, `expiry`, and the
   chosen profile. Any mismatch aborts before application traffic.
4. The first connection that completes the proof atomically claims the secret;
   later connections get no reply. Both sides erase ephemeral keys on close,
   failure, or expiry.

Reusing the NIP-44 v2 construction is preferable to inventing a new cipher, but
NIP-44's Nostr-specific framing does not apply. A Noise pattern is the
alternative; pick one and do not negotiate crypto in v1.

## Security and failure

- Never treat the BLE MAC as identity. Resolvable private addresses rotate and
  are resolved by the OS, not by the application.
- Advertising is public: no secret, account address, or stable identifier in the
  advertisement or device name.
- No store-and-forward. Both peers must be online and the wallet foregrounded;
  a byte stream that stalls past the handshake deadline fails the attempt.
- Bound connections, frames, reassembly, and pending requests. A GATT write flood
  must not grow memory.
- No silent fallback to a relay or another transport after a BLE failure; require
  a new invitation, as the session draft requires for envelope failures.

## Relation to the session ERC

Two shapes are possible:

1. A standalone BLE ERC that references the session draft's control semantics
   (base controls, selection, batch, close) and defines only the transport.
2. A transport profile of a future transport-agnostic session ERC, alongside a
   relay profile, selected by `transport` in the invitation.

Option 2 avoids duplicating lifecycle prose, but requires refactoring the
current relay-specific draft first. Either way, BLE must not gain implicit
provider methods, permissions, or approval; `transport=ble` is admission, not
authorization.

## Open items

- Desktop wallet as peripheral: test macOS, Windows, and BlueZ GATT servers.
- Whether bonding/LE Secure Connections is required in addition to E2EE, and how
  the browser's OS-level pairing prompt is surfaced.
- Exact retransmit/ACK design and the maximum frame size for 23-byte MTUs.
- Reconnect using `getDevices()` after a dropped link, and whether the one-time
  secret survives a reconnect (the relay draft rotates transport keys).
- Hardware-free tests: Web Bluetooth mock, BlueZ virtual HCI, and a GATT
  conformance harness.

## References

[Web Bluetooth](https://webbluetoothcg.github.io/web-bluetooth/); Bluetooth Core
GATT/ATT; [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md);
[RFC 5869](https://www.rfc-editor.org/rfc/rfc5869); MDN Web Bluetooth API.
