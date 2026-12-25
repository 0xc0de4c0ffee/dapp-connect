# `lib/identity` specification

Status: alpha. Normative syntax helpers.

## Scope

Pure syntax validation for identity and naming. No network, resolution, or
fetching.

## API

- `parseNip05(value)` → `{ local, domain }`: one `@`, local
  `[a-z0-9\\-_.]{1,64}`, lowercase domain with labels of 1–63 characters and a
  2–63 character TLD.
- `nip05Url({ local, domain })` → `https://<domain>/.well-known/nostr.json?name=<local>`.
- `isEthName(value)`: lowercase labels ending in `.eth`.
- `isWeiName(value)` / `isGweiName(value)`: single label plus `.wei` or `.gwei`.

ENS reads live in [`lib/ens`](ENS.md).

## Rules

- Helpers validate syntax only. Callers resolve ENS, `.wei`/`.gwei` records, or
  NIP-05 documents.
- `.eth`, `.wei`, and `.gwei` are naming conventions. They imply no origin,
  issuer, or authority.
- `.wei` and `.gwei` are single-label application names under ENS conventions.
- NIP-05 maps a DNS name to a pubkey and does not identify a person or grant
  authorization. Fetching clients verify the returned pubkey.

## Security

`*.eth.limo` is a hosted gateway view; an HTTPS response alone proves neither
ENS ownership nor CID content. Callers requiring attribution verify the ENS
record and content separately. Names never authorize operations.

## References

NIP-05; ENSIP-5/10/19; [`ens`](ENS.md); [names and identity](../research/ECOSYSTEM.md#names-and-identity).
