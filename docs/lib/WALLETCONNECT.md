# `sdk/src/walletconnect` specification

Status: alpha. Normative for WalletConnect v2 support.

## Scope

WalletConnect v2 `wc:` pairing URIs, CAIP-2/CAIP-10 identifiers, X25519 +
HKDF + ChaCha20-Poly1305 envelopes, `wc_sessionRequest` EVM adapter, and the
session lifecycle. The module does not import the Nostr core; shared EVM codec
types come from `dapp-connect/shared`.

## Modules

- `constants.ts`: key/method/relay patterns, method names, 1 MiB message cap.
- `caip.ts`: `parseCaip2`, `parseCaip10`, `parseEvmCaip2`.
- `crypto.ts`: key pairs, symmetric key derivation, topics, type 0/1 envelope
  encode and decode.
- `uri.ts`: `parseWcUri` shape parser, `formatWcUri`, `isWcPairingExpired`.
- `rpc.ts`: JSON-RPC types, request helpers, session-request parsing.
- `adapter.ts`: `WalletConnect.forward` and `handleEncoded`; validates EVM
  chain, expiry, and bounds; forwards chain context; preserves application error
  codes.
- `session.ts`, `session-types.ts`, `session-validation.ts`: proposal,
  settlement, request, event, update, extend, ping, and delete state machine
  with bounded validation.

## Rules

- CAIP identifiers, `wc:` URIs, IRN relay fields, topics, and `wc_session*`
  methods remain in this module and do not appear in `ConnectionState`.
- Runtime cryptography uses `@noble/*`. `@walletconnect/*` packages are
  development/test dependencies; the external harness may use
  `@walletconnect/core` for an authenticated IRN check.
- Requests are authenticated and bounded before forwarding. The chain must be
  decimal CAIP-2 `eip155:<id>`, is passed as `EvmRequestContext`, and hosts
  reject a mismatch. Nested request expiry is retained and must be 5 minutes to
  7 days ahead.
- Session expiry must be in the future. A request-level expiry must be 5
  minutes to 7 days ahead.
- `LOCAL_WC_DAPP_KEY_PAIR` and `LOCAL_WC_WALLET_KEY_PAIR` are deterministic
  localhost/CI keys and must not be used on public relays or with real accounts.

## Security

- Pairing URIs are bearer secrets. `parseWcUri` validates shape only; callers
  reject expired pairings with `isWcPairingExpired(pairing)`.
- A session request is authorized by settled namespaces, not metadata.
- Settlement binds the relay to the proposal response and proposed relay list.
  The negotiated relay is retained in session state.
- Type-1 envelopes are accepted only from the session peer. The embedded sender
  key is not authentication by itself.
- `approve`, `update`, `extend`, and `delete` stage state; only one transition
  may be pending. Call `acknowledge(id)` after peer acceptance or `reject(id)`
  to roll back. `approve` returns the settlement request ID. A peer delete or
  expiry clears pending state so late rejection cannot reopen the session.
- Expired sessions reject `seal` and `open` as well as active-session methods.
  A staged delete does not bypass expiry, and failed staging leaves no delete
  flag.

## Open items

Hosted IRN authentication is external and requires a project ID. Session
persistence and backup are application-owned.

## References

WalletConnect v2 specifications; CAIP-2/10/25/27;
[WalletConnect Sign](https://specs.walletconnect.com/2.0/specs/clients/sign/session-proposal).
