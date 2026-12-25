# Stealth notifications and refunds research

Status: informative and deferred. No `stealth=v1`, stealth-payment, or escrow
wire exists in the specifications or implementation.
[ERC-5564](https://eips.ethereum.org/EIPS/eip-5564) defines Ethereum stealth
meta-addresses and on-chain `Announcement` events;
[ERC-6538](https://eips.ethereum.org/EIPS/eip-6538) defines meta-address
registration. [BIP-352](https://github.com/bitcoin/bips/blob/master/bip-0352.mediawiki)
is a Bitcoin scan/spend precedent. Nostr notifications may supplement but cannot
replace on-chain announcement and scanning.

## Recipient-tweaked notification

For receiver secret/public key `(d, P)`, fresh salt, `Q = P + H(salt)·G`, and
`q = d + H(salt) mod n`. A sender encrypts with its transport key and public `Q`;
the receiver decrypts with `q` and the sender public key. Salt is detection
material and must not be stored with `q`: disclosure of both reveals `d`.
NIP-44 has no forward secrecy. NIP-59 wrappers must use an independent signing
key rather than `Q`. NIP-42 and NIP-40 govern relay access and retention, not
fund ownership; relays observe metadata and network identity.

## Refund contract

`CREATE2` address is
`last20(keccak256(0xff || deployer || salt || keccak256(init_code)))`. The
committed deployer, salt, and init code must include asset, amount,
beneficiaries, deadline, and nonce; a later initializer cannot bind terms. An
escrow design requires one terminal claim/refund state, domain-separated claim
signatures (EIP-712/ERC-1271), a fixed refund beneficiary, explicit time
boundaries, ERC-20 fee handling, and censored-claim handling. A Nostr
acknowledgement cannot gate an EVM contract; the trustless acknowledgement is an
on-chain claim. Refunds reveal failed claims, and EIP-6780 prevents reusing a
self-destructed account as a fresh payment address.

## Gate

Choose the product goal (meta-address publication, private notification, or
payment), publish derivation and key-exposure vectors, version separately from
`connect=v1`, and review CREATE2 deployment, salt reuse, front-running, and
refund boundaries before proposing a wire format. NIP-40 expiration is not a
refund deadline.
