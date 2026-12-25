# Stealth notifications and refunds (deferred research)

No `stealth=v1`, stealth-payment, or escrow wire exists in either ERC or this repository. [ERC-5564](https://eips.ethereum.org/EIPS/eip-5564) defines an Ethereum stealth meta-address and on-chain `Announcement`; [ERC-6538](https://eips.ethereum.org/EIPS/eip-6538) registers meta-addresses. [BIP-352](https://github.com/bitcoin/bips/blob/master/bip-0352.mediawiki) is a Bitcoin scan/spend precedent, not an Ethereum address format. Nostr notifications may supplement but cannot replace the on-chain announcement or chain scanning.

## Recipient-tweaked notification

For receiver secret/public `(d,P)` and independently encoded fresh salt, `Q=P+H(salt)·G`, `q=d+H(salt) mod n`. A sender encrypts using its transport secret and public `Q`; the receiver decrypts using `q` and sender public key. Neither knows the other's secret. Salt is one-payment detection material, not a viewing or spending key. If `q` and salt are disclosed together, `d=q-H(salt) mod n`; never store them together or reuse salt. NIP-44 lacks forward secrecy; use an independent random signing key for any NIP-59 wrapper, not `Q`. NIP-42 and NIP-40 govern relay access/retention, not fund ownership, and relays can still observe `p`, timing, size, IP and auth identity.

## Refund contract is separate

`CREATE2` address = `last20(keccak256(0xff || deployer || salt || keccak256(init_code)))`. Only the deployer, salt and init code are committed: a later initializer cannot bind claim/refund terms. If an escrow is designed, commit asset/amount/beneficiaries/deadline/nonce in init code, enforce one terminal claim/refund state, domain-separate claim signatures (EIP-712/ERC-1271), pay a fixed refund beneficiary, specify timestamp/block boundary, and account for ERC-20 transfer fees and censored claims. A Nostr ACK cannot gate an EVM contract; the only trustless acknowledgement is an on-chain claim. A refund publicly links the sender and reveals a failed claim; EIP-6780 prevents recycling a self-destructed account as a fresh payment.

## Gate

Before proposing a new wire, choose the product goal (meta-address publication, private notification or payment), publish derivation and key-exposure vectors, retain chain-scan fallback, version separately from `connect=v1`, and review duplicate CREATE2 deployment, salt reuse, front-running and refund boundary. NIP-40 expiration is never a refund deadline. None of this changes either ERC's session or manifest rules.
