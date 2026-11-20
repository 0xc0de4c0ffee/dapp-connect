# Ethereum Magicians discussion posts (drafts)

Post these as **two separate threads**. Replace the draft links with stable
public URLs before posting, then put each thread's specific URL in its ERC's
`discussions-to` field. Neither proposal has an assigned ERC number.

## Thread 1 — Pairwise Sessions over Nostr Relays (`connect=v1`)

**Suggested title:** ERC draft: Pairwise Sessions over Nostr Relays

### Proposal

This draft defines a bidirectional, encrypted provider session between an
application and a wallet over Nostr relays. A `dapp://` or `whisper://`
invitation fixes a pairwise transport key, one-time admission secret, relay
set, and NIP-44/NIP-59 envelope. Both peers subscribe before pairing, agree
on intersecting relays, and confirm the bound peer before dispatching
application requests. `session_select` admits methods independently in each
direction; the wallet still decides account access and approvals.

The `dapp` profile carries Ethereum provider requests and events; `whisper`
allows application-defined methods. For short-lived delivery, NIP-59
uses ephemeral kind `21059`, or stored kind `1059` with NIP-40 expiration
for `1..300` seconds. Direct NIP-44 encryption is carried in NIP-46 kind `24133` at retention `0`.
The invitation selects the envelope from the first event.

**Draft:** [Pairwise Sessions over Nostr Relays](DAPP-CONNECT.md).
Replace this relative link with the public draft URL when posting.
The companion metadata proposal is discussed in its own thread.

### Feedback requested

1. Are the one-time-secret claim, ready-before-connect ordering, and
   confirmation ping sufficient for independent pairing implementations?
2. Are directional method selection and wallet approval clearly separated?
3. What hosted-relay combinations should be tested for NIP-40 retention,
   NIP-42 authenticated reads/writes, and recipient-only delivery?
4. Are the `1059`/`21059` retention split and direct `24133` envelope
   interoperable with deployed relay policies?

This is a draft, not a claim of independent interoperability. Local tests
pass, but the [open code/spec gaps](TASK.md) and external relay verification
remain. Please comment on wire rules and deployment constraints separately.

## Thread 2 — Decentralized Application Manifest

**Suggested title:** ERC draft: Content-Addressed Application Manifest

### Proposal

This draft defines a CIDv1/DAG-CBOR application metadata root with links to
ABIs, icons, and optional ERC-7730 clear-signing descriptors. An envelope
can carry signatures over the root CID. Discovery selects one location;
retrieval verifies addressed bytes; signature verification and binding to
the application are separate steps. The root's asserted origin and a
verified signature alone do not establish that the signer controls a
particular application. The manifest supplies display and signing context,
not RPC permission.

**Draft:** [Decentralized Application Manifest](DAPP-MANIFEST.md).
Replace this relative link with the public draft URL when posting.

### Feedback requested

1. Does the separation between discovery principal, verified signer, and
   independently established application identity make the trust boundary
   clear enough for wallet UI?
2. Are explicit CID, same-origin well-known path, and ENS discovery worth
   retaining at the proposed priority without fallback?
3. For ENS contenthash paths, which interoperable proof of inclusion should
   a resolver expose before a gateway response can be trusted?
4. Are the leaf-role bounds and optional-leaf failure behavior suitable for
   ABI/descriptor consumers?

This is a draft. The [implementation gaps](TASK.md), including fetch-limit
overrides and ENS path proof enforcement, are recorded rather than treated as
implemented conformance.
