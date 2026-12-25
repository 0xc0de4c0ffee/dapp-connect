# ERC draft cross-review

Informative review for the [session](../DAPP-CONNECT.md) and
[manifest](../DAPP-MANIFEST.md) drafts. The drafts define wire behavior;
[STATUS](../STATUS.md) and [TASK](../TASK.md) track implementation gaps.

| Boundary | Draft responsibility | Delegated |
|---|---|---|
| Session | Invitation, envelope/retention, pairing, method advertisement, selection, correlation | NIP-01/11/40/42/44/59 behavior; host approval |
| EVM | Effective-chain precedence, provider events | EIP-1193/1474/5792/747 semantics; signing policy |
| Manifest | DAG-CBOR envelope, CID-linked root, signatures, verified retrieval, leaf bounds | IPLD proofs, name resolution, ERC-7730, wallet policy |

## Retained decisions

- Method-chain conflicts return `-32602`. `4901` indicates an unavailable
  effective chain while connected elsewhere.
- Manifest envelope and root are exact-byte canonical DAG-CBOR (`0x71`). Root
  vector `{"version":1,"name":"Example","updatedAt":0}` has CID
  `bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrdritxatxk6hki`.
- Leaves are single CID-verified `raw` or `dag-cbor` blocks. Media type
  determines interpretation. `agents` is untrusted context.
- Session schemes are `dapp` and `whisper`. Manifest inline wrappers,
  structured maintainers, implicit name discovery, and unreferenced block
  declarations reject. Unknown bounded extensions are preserved and included in
  the containing CID; `Link` and `Signature` are closed.
- Eight MiB bounds retrieved leaf bytes. Opaque identity fields, CAIP-10
  signers, numeric `standards`, `agents` Markdown, and `BlockInfo.name` are
  publisher claims.

## Implementation evidence

| Draft rule | Evidence | State |
|---|---|---|
| Stored expiry and NIP-40 relay evidence | `transport/receive.ts`, `transport/outbound.ts` enforce expiration and NIP-11 support | Implemented |
| Per-relay admission | `common/relay-subscription.ts` exposes EOSE hints, auth retry, and CLOSED reasons | Implemented |
| One-use admission and reconnect safety | Atomic secret claim; busy reconnect returns `-32002`; failed confirmation closes | Implemented |
| JSON-RPC and provider errors | Malformed `chainId` `-32602`; empty reconnect overlap `-32002`; method conflicts `-32602` | Implemented |
| Manifest schema and bounds | `manifest/parse.ts` rejects invalid known fields and unreferenced blocks; extensions remain bounded | Implemented |
| Manifest proofs and trust | Single-block verification; signed presentation checks signatures and optional trusted origin/signers | Implemented; CAR proof open |

Manifest leaf retrieval is single-block; UnixFS traversal and contenthash path
proofs are outside `v1`. Module ownership follows `docs/lib/` boundaries.

Sources: EIP-1, EIP-1193, NIP-01, NIP-42, NIP-44, NIP-59, CID, and Trustless
Gateway specifications.
