# Session groups and attached helpers

Status: informative research. This note does not change the pairwise
[Dapp Connect](../DAPP-CONNECT.md) wire format. It explores how a wallet user
could attach another wallet, agent, or helper to one dapp context as a session
group: `dapp <-> Alice <-> Bob`.

## Problem

A Dapp Connect session binds one dapp transport key to one wallet transport key.
The wallet may already manage multiple independent dapp sessions, each with its
own ephemeral key and directional method selection. Users also want a helper
device, co-signer, or agent to participate in the context established by Alice
and the dapp without sharing Alice's private key or making every attachment a
new dapp connection.

The group is an application composition over pairwise sessions unless a future
wire revision standardizes group keys.

## Candidate models

| Model | Members | Authority boundary | Main tradeoff |
|---|---|---|---|
| Chained helper sessions | `dapp <-> Alice`, `Alice <-> Bob` | Alice reviews and relays helper requests/responses | Simple; Alice must be online or queue work |
| Explicit group transcript | `dapp`, `Alice`, `Bob` | Each member key signs envelopes; group membership is an application record | Requires membership, ordering, and rekey rules |
| Delegated capability | `Alice` grants `Bob` a scoped subset | Alice signs a bounded grant; Bob acts under that scope | Clear revocation; needs policy evaluation at the wallet |
| Shared epoch key | One group key per epoch | All holders can decrypt group traffic | Fast fan-out; removal needs rekey and compromise is broad |

Chained helper sessions reuse the existing pairwise protocol with no new event
kinds. An explicit group transcript is the first model that needs new wire
objects, so it should remain research until requirements are clear.

## Group context for Alice

Alice remains the wallet and approval authority. A group record could identify:

- `groupId`: random local identifier, not an authorization claim.
- `primarySession`: existing pairwise session between Alice and the dapp.
- `members`: one transport public key per attached wallet/helper with a label,
  role (`helper`, `agent`, `co-signer`), and attachment epoch.
- `scope`: selected methods, contracts, chains, expiry, and maximum request
  shape that Bob may observe or answer.
- `policy`: whether Bob sees requests, proposes signatures, or only receives
  explicit Alice-approved summaries.

Bob receives a fresh pairwise transport key. The dapp key stays known to Alice
unless the dapp explicitly opts into group membership. Alice's wallet UI should
show Bob's key, relay set, scope, and last activity separately from the primary
dapp session, matching the multi-session dashboard.

## Relay and encryption sketch

- Each pair uses its own NIP-44 conversation key. A group envelope, if added
  later, should nest pairwise ciphertexts or carry a group epoch key wrapped to
  each member rather than broadcasting one shared event body.
- Relays observe member recipient tags, timing, and sizes. A helper's relay
  intersection may differ from the dapp intersection; Alice can relay only
  bounded, decoded payloads, not raw transport events.
- Correlation and replay protection must stay per member key and per direction.
  Existing `(sender, id)` dedupe does not span members.
- Removing Bob changes the epoch or closes the attachment session. A future
  group envelope needs explicit `previousEpoch` or membership version checks.
- Attached helpers must not silently widen method selection or contract scope.

## Approval and privacy

- Dapp requests are still admitted and approved by Alice. Bob's presence does
  not imply approval.
- If Bob is an agent helper, Alice should show a clear policy statement and a
  local revoke action. Agent-supplied output is untrusted text until Alice
  approves a concrete request.
- A helper can be offline; Alice may queue an approval summary, but proposals
  need bounded expiry and cannot execute without the normal local approval.
- A group member must not learn unrelated sessions or accounts managed by the
  wallet. Approval metadata should name the group and member while omitting
  other session keys.

## Research questions

- Should a helper join through a wallet-generated attachment URI, a separate
  pairwise invitation, or an in-person QR handshake?
- Is group membership a wallet-local record only, or must the dapp receive a
  signed member list before sending requests?
- How are partial signatures thresholdized without turning the helper into a
  co-custodian of the account key?
- What evidence proves Bob saw the same manifest and request bytes as Alice?
- How should multi-session relay intersections and rate limits interact with a
  group of helpers?
- Which tests are needed before drafting a wire extension: membership epochs,
  removal and rekey, stale member replay, relay churn, offline helpers, scoped
  delegation, and cross-session isolation?

No protocol change is proposed here. The example wallet can already host
multiple independent sessions; a future note can build group composition on
the same session registry after requirements are settled.
