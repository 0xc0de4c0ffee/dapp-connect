# ERC draft cross-review

Informative findings for the proposed [session](../DAPP-CONNECT.md) and
[manifest](../DAPP-MANIFEST.md) drafts. The drafts define the wire;
[STATUS](../STATUS.md) and [TASK](../TASK.md) track implementation gaps.

| Boundary | Draft owns | Delegated to |
|---|---|---|
| Session | invitation, envelope/retention, pairing, methods advertisement and confirmation, directional selection/correlation | NIP-01/11/40/42/44/59 behavior; host-owned approval |
| EVM | effective-chain precedence, provider-event transport | EIP-1193/1474/5792/747 semantics; signing policy |
| Manifest | DAG-CBOR envelope, exact-byte CID-linked root, signed root CID, verified fetch, leaf bounds | IPLD codecs/proofs, name resolution, ERC-7730 and wallet policy |

## Decisions retained

- Method-chain conflicts use `-32602`, not `4901` (unserviceable chain while
  connected elsewhere). `disconnect.code` follows EIP-1193 CloseEvent codes.
- Manifest envelope and root are exact-byte canonical DAG-CBOR (`0x71`); plain
  JSON, DAG-JSON, and other root codecs are invalid. Hash exact fetched bytes,
  never a re-encoding. Vector root `{"version":1,"name":"Example","updatedAt":0}`
  has CID `bafyreiapvzjrynhtjjhq3kyd32n2qenus7i6baulomzerrdritxatxk6hki`.
- Leaves are single CID-verified `raw` or `dag-cbor` blocks; `dag-pb`/UnixFS and
  recursive retrieval are outside v1. Media type, not filename or gateway
  header, selects interpretation; `agents` grants nothing.
- `dapp` and `whisper` are the only session schemes; no legacy profile exists.
  Inline wrappers, structured manifest maintainers, `links`, implicit name
  discovery, and unreferenced block declarations are rejected; name resolution
  stays host-owned. Unknown envelope/root/contract/block extensions are
  preserved, bounded by block size and DAG-CBOR rules, and included in the
  containing CID; `Link`/`Signature` are closed.
- Eight MiB bounds retrieved leaf bytes; proof/CAR overhead needs its own bound.
  Opaque identity fields, CAIP-10 signers, numeric `standards`, `agents`
  Markdown, and `BlockInfo.name` hints are publisher claims, not authorization.

## Current implementation audit

| Draft rule | Evidence | State |
|---|---|---|
| Stored expiration equality and NIP-40 relay evidence | `transport/receive.ts` / `transport/outbound.ts` enforce exact stored expiration and NIP-11 `supported_nips` 40 | Closed |
| Per-relay admission seam | `common/relay-subscription.ts` exposes NIP-67 EOSE hints and CLOSED reasons; NIP-42 auth-required retry; readiness revokes on read failure | Closed |
| One-use admission and reconnect safety | relay normalization before secret claim; inbound work blocks reconnect with `-32002`; failed reconnect reply closes symmetrically | Closed |
| JSON-RPC/provider errors | malformed `chainId` `-32602`; empty reconnect overlap `-32002`; SDK method conflicts `-32602`; CloseEvent codes | Closed |
| Manifest schema and bounds | `manifest/parse.ts` rejects inline wrappers, unreferenced blocks, and invalid known fields; unknown extensions remain bounded and CID-bound; explicit CID/path discovery | Closed |
| Manifest proof and trust | `manifest/blocks.ts` single-block verification; signed preview verifies every signature and optional host `trustedOrigin`/`trustedSigners`; unsigned display separate | Closed for host opt-in; CAR proof open |

Manifest leaf retrieval is single-block only; DAG-PB/UnixFS and recursive
retrieval are out of scope, and contenthash/path discovery is unused. Keep
module boundaries: envelope/validation in `wire`/`transport`, Connect/Accept
parsing in `session/handshake`, pairing state in `session/pairing`, inbound
flow in `session/inbound`, controls in `methods/controls`, manifest byte
verification/decode in `manifest/fetch`, strict schema decode in
`manifest/decode`, model validation in `manifest/parse`, application trust and
approval outside.

Sources: [EIP-1](https://eips.ethereum.org/EIPS/eip-1),
[EIP-1193](https://eips.ethereum.org/EIPS/eip-1193),
[NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md),
[NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md),
[NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md),
[NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md),
[CID](https://specs.ipfs.tech/cid/),
[Trustless Gateway](https://specs.ipfs.tech/http-gateways/trustless-gateway/).
