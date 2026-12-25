# Bluetooth Low Energy transport proposal

Status: informative proposal for a separate transport specification. It is
unimplemented and is not part of [Dapp Connect](../DAPP-CONNECT.md) or its
relay envelopes.

## Goal and reuse

Provide QR-first pairing between a browser dapp and a wallet over Bluetooth Low
Energy using the session control semantics: request IDs, controls, selection,
batch, and close. A separate transport specification owns discovery, GATT
framing, and the handshake.

## Roles and browser constraint

Web Bluetooth exposes a GATT client. Browsers cannot advertise or host a GATT
server, and support is limited to Chromium-based browsers on desktop and
Android.

| Peer | BLE role | Constraint |
|---|---|---|
| Browser dapp | Central (GATT client) | Chromium, secure context, user gesture, origin permission |
| Native wallet | Peripheral (GATT server) | Foreground on mobile |
| Native dapp | Central or peripheral | Platform peripheral support varies |

A browser-compatible flow requires the wallet to scan the QR and advertise a
per-invitation service, and the browser to connect as central.

## Discovery

```text
dapp://<dapp-pubkey>?connect=v1&transport=ble&service=<uuid>&secret=<hex64>&expiry=<unix>
```

`service` is an RFC 4122 UUID derived from
`HMAC-SHA256(secretBytes, "ercx-ble-service")[0..16]` with version and variant
bits set. The service UUID is public for the invitation lifetime and is not an
encryption key. `transport=ble` belongs to a separate closed parameter set; the
relay `connect=v1` parser rejects it. `expiry` is required and short.

## Framing

One GATT service with a write characteristic `tx` and notify characteristic
`rx` carries framed messages:

```text
version(1) | type(1) | flags(1) | reserved(1) | seq(4) | length(4) | ciphertext
```

Frames fragment to the negotiated ATT payload (MTU minus 3). `length` is the
plaintext length. AEAD associated data binds `seq` and the handshake transcript.
Reassembly is bounded, for example 64 KiB per frame. Out-of-window, duplicate,
oversized, or invalid-tag frames are dropped without closing the session.
Write-without-response and notifications require an application ACK or bounded
retransmission window.

ATT MTU defaults to 23 bytes and may negotiate 185 (iOS) or 517 (Android). Both
peers require MTU 32 or higher and terminate if negotiation fails. Connection
intervals start at 7.5 ms; throughput may require session chunking for large
payloads.

## Secure channel

BLE link encryption does not provide end-to-end authentication. Require an
application-layer AEAD:

1. The QR authenticates the dapp ephemeral public key `D` and carries the
   one-time secret.
2. The wallet generates ephemeral `W` and sends an AEAD proof. Both derive
   directional keys from `HKDF(ECDH(W, D), secret, transcript)`.
3. The transcript binds version, both public keys, service, expiry, and profile.
4. The first completed proof atomically claims the secret; later connections
   receive no reply. Ephemeral keys are erased on close, failure, or expiry.

NIP-44 v2 primitives may be reused with transport-specific framing, or a Noise
pattern may be selected. Cryptographic negotiation is not part of version 1.

## Security and limits

- BLE MAC addresses are not identity; resolvable private addresses rotate.
- Advertisements contain no secret, account address, or stable identifier.
- Store-and-forward is unavailable; both peers must be online.
- Bound connections, frames, reassembly, and pending requests.
- A failed BLE attempt requires a new invitation. It does not switch to relay
  transport.

## Open items

Desktop peripheral support, OS pairing requirements, retransmission windows,
reconnect using `getDevices()`, and hardware-free test fixtures remain open.

## References

Web Bluetooth; Bluetooth Core GATT/ATT; NIP-44; RFC 5869.
