# `lib/identity` specification

Status: alpha. Normative.

## 1. Scope

Pure syntax helpers for identity/naming. **No network, no resolution, no fetch.**

## 2. API

- `parseNip05(value)` → `{ local, domain }`: exactly one `@`, local
  `[a-z0-9\-_.]{1,64}`, lowercase domain (labels, 1–63 chars, TLD 2–63).
- `nip05Url({local, domain})` → `https://<domain>/.well-known/nostr.json?name=<local>`.
- `isEthName(value)`: lowercase labels ending in `.eth`.
- `isWeiName(value)` / `isGweiName(value)`: single label + suffix.

ENSv2 reads live in [`lib/ens`](ENS.md), not here.

## 3. Rules

- Validation only; the caller resolves ENS/CCIP-Read, the `.wei`/`.gwei`
  registries, or fetches NIP-05 documents.
- `.wei`/`.gwei` are application naming hints; they imply no origin, issuer, or
  authority.
- NIP-05 identifies a pubkey under a DNS name — not a person and not
  authorization; fetching must verify the returned pubkey hex.

## 4. Security

- `*.eth.limo` is a hosted gateway view; an HTTPS response alone is neither
  ENS ownership proof nor CID proof. Callers that require identity attribution
  must verify the ENS record and content separately.
- A name never authorizes an operation; trust roots stay the resolver owner.

## 5. Open items

- CAIP-10 display helpers and ENS reverse (forward-checked) are app-side; the
  ENSv2 adapter exposes reverse lookup but leaves display policy to the app.
- No NIP-05 fetcher here by design.

## 6. References

- NIP-05; ENSIP-5/10/19; [`ens`](ENS.md); [names and identity](../research/ECOSYSTEM.md#names-and-identity).
