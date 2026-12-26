# Post-quantum transport, framing, and chunk redesign (`connect=v1` research)

Status: informative research for the draft
[Dapp Connect `connect=v1`](../DAPP-CONNECT.md) specification. Both classic
and PQ wraps are retained during research; any retirement of non-PQ wraps is
deferred to finalization. Core prototype: `core/src/wire/pq.ts` and
`core/tests/ercx/pq.test.ts`.

## 1. Threat model & unmodified Schnorr relays

`connect=v1` uses NIP-44 v2 (`secp256k1` ECDH + ChaCha20) inside BIP-340
Schnorr-signed Nostr events (`21059`, `1059`, `24133`):

- **Store-now-decrypt-later (SNDL):** Even with ephemeral keys and reconnect
  rotation, recorded ciphertexts can be decrypted once a CRQC breaks
  `secp256k1` ECDH.
- **Relay IP & metadata leaks:** Relays observe client IP addresses, TLS/TCP
  timing, `#p` tags, event kinds, and sizes. PQ encryption protects payload
  confidentiality against SNDL; IP anonymity requires network-layer transport
  such as Tor `.onion` relays ([TOR-RELAYS](TOR-RELAYS.md)).
- **Relay compatibility constraint:** Outer Nostr events MUST remain standard
  NIP-01 BIP-340 Schnorr events so deployed relays validate, route, expire
  (NIP-40), and authenticate (NIP-42) with zero changes. PQ confidentiality is
  wrapped **inside** the payload.

## 2. PQ KEM suite comparison (algorithm agility)

| Suite | Standard / Family | Public key | Ciphertext | Shared secret | Fit in `connect=v1` |
|---|---|---:|---:|---:|---|
| `ml-kem-768` | NIST FIPS 203 (module lattice) | 1,184 B | 1,088 B | 32 B | Default single-event handshake |
| `x-wing` | IETF CFRG (`X25519` + `ML-KEM-768`) | 1,216 B | 1,120 B | 32 B | Standard hybrid KEM (32 B seed) |
| `ml-kem-1024` | NIST FIPS 203 (Level 5) | 1,568 B | 1,568 B | 32 B | High-margin single-event handshake |
| `sntrup761` | Streamlined NTRU Prime (OpenSSH) | 1,158 B | 1,039 B | 32 B | Alternative lattice family |
| `FrodoKEM-640/976/1344` | Unstructured LWE (conservative) | 9.6–21.5 KB | 9.8–21.7 KB | 16–32 B | Requires chunking on tight relays |
| `ML-DSA-65` | NIST FIPS 204 (signature, not KEM) | 1,952 B | 3,309 B sig | — | Future manifest/account auth only |

Future conservative PQ KEMs (e.g. FrodoKEM at 10–22 KB) can exceed strict
NIP-11 `max_content_length` limits, making clean binary chunking essential.

## 3. URI-first PQ negotiation & KEM handshake

Because KEMs are **asymmetric** (`KeyGen -> (ek, dk)`, `Encaps(ek) -> (ct, ss)`,
`Decaps(dk, ct) -> ss`) and `ek` is >= 1.1 KB, raw PQ keys do not belong in QR
URIs. Instead, the out-of-band URI carries compact, algorithm-agile flags:

- `pubkey` / key `authority`: **32 bytes (64 hex)** = classical `k1` NIP-59;
  **64 bytes (128 hex)** = hybrid `k1_32B ‖ pq_digest_32B`, where
  `pq_digest_32B = SHA3-256("ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek)`.
- `pq=<suite>` (repeated query keys, e.g. `pq=ml-kem-768&pq=ml-kem-1024`) —
  ordered list of acceptable suites (`ml-kem-512` is excluded per NIST/NCSC/TLS
  Category 3 baseline guidance). PQ requires `envelope=nip59` (direct `nip44`
  is rejected). With `pqPolicy: 'required'`, both peers fail closed without
  silent downgrade.

Implemented 1.5-RTT URI-verified handshake (reusing `session_capabilities`):

1. **`session_connect`** (responder → inviter): selects `pq: { suite }`.
2. **`Accept`** (inviter → responder): reveals its committed `pq: { suite, ek }`.
3. **`session_capabilities`** (responder → inviter): verifies
   `SHA3-256("ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek) === pq_digest_32B` from the
   64-byte URI key (blocking MITM substitution), runs `Encaps(ek) -> (ct, ss)`,
   and sends `pq: { suite, ct }`.

Both peers derive directional 32-byte keys `(k_i2r, k_r2i)` (`dkLen = 64`) via
**SHAKE256** (FIPS 202, paired with FIPS 203 ML-KEM and NIST SP 800-227 —
keeping 256-bit strength for `ml-kem-1024` without mixing SHA-2 and SHA-3):
`(k_i2r, k_r2i) = SHAKE256("ercx-pq-v1:" ‖ suite ‖ ":" ‖ kem_ss ‖ psk ‖ salt ‖ SHA3-256(transcript), 64)`.

- **Layered pure-PQ vs. combined hybrid KEM:** In `connect=v1`, standard NIP-59
  (`21059`/`1059`) already provides the outer classical `secp256k1` + NIP-44 v2
  lock, so the inner `pq:v1:` lock uses pure FIPS 203 `ML-KEM` + PSK + Noble
  `XChaCha20-Poly1305` without redundantly stacking a second elliptic curve. If
  a future profile ever drops NIP-59/NIP-44 entirely, `@noble/post-quantum/hybrid.js`
  (`ml_kem768_x25519` X-Wing, `QSF_ml_kem768_p256`) provides an audited
  single-KEM hybrid directly. Suite negotiation stays open/algorithm-agile so
  any mutually supported PQ suite can be negotiated.
- **Multi-suite 64-byte URI commitments (Binary Merkle vs. fixed-prefix DAG-CBOR):**
  - **Binary Merkle root (implemented in `core/src/wire/pq.ts`):** Leaves are
    `SHA3-256(0x00 ‖ "ercx-pq-key-v1:" ‖ suite ‖ ":" ‖ ek)` and internal nodes
    are `SHA3-256(0x01 ‖ left ‖ right)` (odd-tail promotion, no leaf
    duplication). Any number of suites compresses into the 32-byte half of the
    64-byte URI key (`k1_32B ‖ pq_root_32B`), with `0` proof hashes for 1 suite
    and `O(log2 N)` 64-hex sibling hashes in `Accept.pq.proof` for `N >= 2`,
    requiring zero CBOR or pinning for ephemeral session keys.
  - **Fixed-prefix DAG-CBOR raw 32-byte digest (future non-ephemeral bridge):**
    A canonical DAG-CBOR map `{ suite -> ek }` hashed with `SHA3-256` (omitting
    fixed CIDv1 `0x01 0x71 …` prefixes when codec/hash are fixed, and without
    IPFS pinning for ephemeral keys) yields the same 32-byte commitment and
    maps cleanly to full CIDv1 (`bafyrei…`) / Tacit `TAC-CID` bundles for
    future non-ephemeral identity keys.

`session_reconnect` rotates both the ephemeral Schnorr key and the ML-KEM
session key by chaining `(k_i2r, k_r2i)` into fresh directional epoch keys.

### Invitation encoding budgets (QR ECC-M)

| Encoding | Typical chars | QR version | Tradeoff |
|---|---:|---:|---|
| `dapp://` query (1 relay, no PQ) | ~210–260 | V9–V10 | Human-readable URL |
| `dapp://` query (3 relays + `pq` + `pqk` + `manifest`) | ~360–440 | V12–V14 | Compact mobile QR |
| Compact DAG-CBOR + base64url (`connect=v1:<raw>`) | ~170–290 | V8–V11 | ~20–30% shorter; deterministic CBOR |
| Inline `ML-KEM-768` `ek` (`car:` / base32 / hex) | 1,827 / 2,022 / 2,508 | V30–V40 | Too dense for fast QR scanning |

## 4. Chunk redesign: binary framing, sizing, and compression

### Precedent: Noise & MLS (RFC 9420)

Both Noise and MLS ban compression in crypto/handshake layers because
**compressing before encryption** on attacker-influenced + secret data leaks
secrets via ciphertext length (CRIME/BREACH), while **compressing after
encryption** does nothing (uniform random ciphertext is incompressible and
slightly expands). Modern E2EE protocols instead use **rigid binary framing**
plus optional **padding**.

### Wire-size comparison (32,768 B JSON ABI / manifest payload)

| Strategy | Inner bytes | Wire chars | Net factor | Oracle risk |
|---|---:|---:|---:|---|
| Current `chunk:v1:<idx>:<base64url>` in NIP-44 (`24133`) | 32,768 | ~58,250 | **~1.78×** | None |
| Current `chunk:v1:<idx>:<base64url>` in NIP-59 (`21059`/`1059`) | 32,768 | ~77,600+ | **~2.37×+** | None |
| Binary inner chunk `[ver(1B) ‖ flags(1B) ‖ idx(varint) ‖ bytes]` + single outer base64 | 32,768 | ~43,750 | **~1.34×** | None |
| Opt-in pre-encryption `deflate-raw` (~3× on JSON/ABI) + binary frame | ~10,920 | ~14,600 | **~0.45×** | **Non-secret bulk only** |

### Redesign targets for `connect=v1` chunks

1. **Single-pass binary inner chunk framing:** Replace nested
   `chunk:v1:<idx>:<base64url>` strings inside encrypted events with a binary
   frame `[ver(1B) ‖ flags(1B) ‖ idx(varint) ‖ raw_bytes]` encoded once at the
   outer NIP-01 `content` layer — cutting ~25–33% of wire size with zero
   compression-oracle risk.
2. **Deterministic chunk sizing:** Replace the ~14-pass encrypt+sign binary
   search in `core/src/session/chunk-outgoing.ts` with a deterministic formula
   from NIP-11 `max_content_length` / `max_message_length` minus exact envelope
   and PQ AEAD overhead.
3. **Narrow, opt-in bulk compression (`encoding: 'raw' | 'deflate-raw'`):**
   - Strictly forbidden on handshakes, secrets, auth tokens, and mixed-trust
     RPC (never compress `session_connect`, signing payloads, or secrets).
   - Permitted only on explicitly marked non-secret bulk chunks (ABIs, public
     manifests, IPLD blocks) with `ChunkRef` declaring `rawBytes` (exact
     uncompressed cap `<= MAX_CHUNK_BYTES`), `wireBytes`, and `sha256` over
     canonical uncompressed bytes.
   - Streaming decompressor MUST abort on `> rawBytes`, reject trailing bytes,
     and enforce a max expansion ratio (e.g. `<= 16×`).

```typescript
type ChunkEncoding = 'raw' | 'deflate-raw';

type ChunkRef = {
  events: Hex64[];
  encoding?: ChunkEncoding; // default 'raw'
  rawBytes: number;         // exact uncompressed byte length (<= MAX_CHUNK_BYTES)
  wireBytes: number;        // exact reassembled wire byte length
  sha256: Hex64;            // SHA-256 of canonical uncompressed bytes
  timeoutMs: number;
};
```

## 5. PKI boundaries & ecosystem alignment

- **Transport keys are not PKI:** Ephemeral Schnorr and PQ KEM keys identify a
  single session transport, never an account, domain, or wallet policy.
- **Nostr PQ:** Community NIP-44 PQ work (`@noble/post-quantum`,
  `@nostr-wot/pq`) converges on hybrid `secp256k1` + `ML-KEM-768`/`1024` inside
  unmodified Schnorr NIP-01 events with independent SHAKE256/SHA3 key derivation.
- **Tacit Starfish & `src-company/tacit-bip39` (`TAC-ADDR` / `TAC-CID`):**
  - Hybrid `secp256k1` + `ML-KEM-768` ("two locks") for memos; Poseidon2
    algebraic hashes for note commitments; Ziren hash-based STARKs on Ethereum.
  - `tacit1…` (uncapped Bech32m, strict single-case) lane `0x10` commits a
    32-byte `SHA-256("tacit-evm-pool-kem-v1" ‖ ek)` digest — matching `pqk=`.
  - `tacit2:` / `tacitp2:` 1,254-byte Full Addresses carry a 4-byte
    domain-separated SHA-256 checksum and wrap into canonical
    `CIDv1(raw 0x55, sha2-256 0x12)` lowercase base32 (`bafkrei…`, 65 chars) or
    `car:` unpadded-base64 CARv1 (~1,827 chars).
- **Ethereum Foundation & Lean Ethereum:** **EIP-7932** adds protocol-level
  signature agility (`SIGRECOVER_PRECOMPILE_ADDRESS`), evaluating `ML-KEM`
  (FIPS 203), `ML-DSA` (FIPS 204), and hash-based `XMSS`/`leanXMSS` for
  consensus. Keeping Dapp Connect transport decoupled lets account and manifest
  signatures adopt EIP-7932 / PQ algorithms independently.
