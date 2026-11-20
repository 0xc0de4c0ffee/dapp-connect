# SDK capability helpers

Status: alpha. Normative for `sdk/src/capabilities/`. These helpers send
application requests through a supplied `Requester`; they do not define a new
transport, persist data, retry implicitly, grant permission, or approve actions.

| Helper | Methods and inputs | Validation / result |
|---|---|---|
| `Sign(requester)` | `signEvent` → `sign.event`, `signTransaction` → `sign.evm_tx`, `signTypedData` → `sign.typed_data`; each sends `params: [payload]`. | JSON-serializable object ≤64 KiB; method-specific schema, account/chain, approval, and signing stay in the wallet handler. Errors: `Event template is invalid`, `Transaction is invalid`, `Typed data is invalid`. |
| `Msg(requester)` | `send(to, body)` → `msg.send` with `{to, body, ts}` (`ts` Unix seconds). | `to` ≤256 characters; nonempty `body` ≤8 KiB UTF-8. Result/ack is application-defined; `to` is not authentication. `msg.inbox` is reserved, not implemented. |
| `Sats(requester)` | `requestPayment(input)` → `pay.request` with `{amountSats, memo?, expiry?}`; `status(id)` → `pay.status` with `[id]`. | Integer sats `1..2,100,000,000,000,000`; memo ≤280 characters; nonnegative Unix-second expiry; status ID 1..128 characters. No amount coercion; invoice, status, and settlement are wallet-owned. |

The receiver independently validates request shape and intent before signing,
messaging, or spending. `pay.*` is **not NIP-47**: no NWC URI, millisats, or
NIP-47 event kinds. See [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md),
[NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md), and
[EIP-712](https://eips.ethereum.org/EIPS/eip-712) for related formats; their
full semantics are not supplied by these helpers.
