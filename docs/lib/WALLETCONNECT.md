# `sdk/src/walletconnect` specification

Status: alpha. Normative.

## 1. Scope

WalletConnect v2 backwards compatibility: `wc:` pairing URIs, CAIP-2/CAIP-10
identifiers, X25519 + HKDF + ChaCha20-Poly1305 envelopes, the `wc_sessionRequest`
EVM adapter, and the relay-agnostic session lifecycle. It MUST NOT import the
Nostr Connect core; the shared EIP-1193 codec lives in
`dapp-connect/shared`.

## 2. Modules

- `constants.ts`: key/method/relay regexes, WC method names, 1 MiB message cap.
- `caip.ts`: `parseCaip2`, `parseCaip10`.
- `crypto.ts`: key pairs, `deriveWcSymKey`, `wcTopic`, envelope encode/decode
  (type 0 with symKey, type 1 with sender key).
- `uri.ts`: `parseWcUri`, `formatWcUri`, expiry check (`wc:<topic>@2?...`).
- `rpc.ts`: WC JSON-RPC types, `wcRequest`, session-request parsing.
- `adapter.ts`: `WalletConnect.forward` / `handleEncoded`; preserves application
  error codes; rejects non-EVM chains and oversized payloads.
- `session.ts`: `WalletConnectSession` state machine for proposal/settlement/
  request/event/update/extend/ping/delete with CAIP namespace authorization.
- `session-types.ts`: WC session parameter, namespace, metadata, and state types.
- `session-validation.ts`: bounded proposal/settlement/request/event/namespace
  validation and JSON-RPC response helpers.

## 3. Rules

- CAIP-2/CAIP-10, `wc:` URIs, IRN relays, topics, and `wc_session*` MUST stay in
  this SDK module; they never appear in `ConnectionState`.
- Envelopes use Noble at runtime; `@walletconnect/*` packages are
  development/test dependencies, not part of this module's wire implementation.
- Examples may dynamically load development-only `@walletconnect/core` for
  authenticated IRN transport. It does not replace this module's session,
  envelope, CAIP, or Noble crypto implementation.
- Requests are authenticated and bounded before forwarding.
- Session expiry MUST be in the future. A request-level expiry, when present,
  MUST be at least 5 minutes and at most 7 days ahead.
- `LOCAL_WC_DAPP_KEY_PAIR` / `LOCAL_WC_WALLET_KEY_PAIR` are deterministic
  localhost/CI keys only; they MUST NOT be used on public relays or with accounts.

## 4. Security

- Pairing URIs are bearer secrets; expiry MUST be enforced.
- A session request is authorized by its settled namespaces, not by metadata.
- Settlement MUST bind the relay to the proposal response and proposed relay
  list; the negotiated relay is retained in session state.
- Type-1 envelopes MUST be accepted only from the session peer; the sender key
  embedded in the envelope is not authentication by itself.
- `approve`, `update`, `extend`, and `delete` stage state. Only one transition
  may be pending at a time. Call `acknowledge(id)` after the peer accepts the
  request or `reject(id)` to roll back. `approve` stages under the returned
  settlement request ID (`approve(...).settle.id`), and remains staged until the
  peer acknowledges that settlement. A peer delete or expiry clears pending
  state so a late rejection cannot reopen the session; conflicting peer
  update/extend requests are rejected while a local transition is pending.

## 5. Open items

- Hosted IRN authentication is available through the external harness but needs
  a configured project ID; independent SDK interoperability remains external.
- Session persistence/backup is application-owned.

## 6. References

- WalletConnect v2 specs; CAIP-2/10/25/27; `docs/lib/WALLETCONNECT.md`.
