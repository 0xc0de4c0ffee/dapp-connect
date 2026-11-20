# Development preview logs

`bun run all` starts both local relays and both Vite demos, and mirrors their
output here:

- `relay.log` — local Nostr relay
- `relay-wc.log` — local WalletConnect relay
- `dapp.log` — dapp Vite server
- `wallet.log` — wallet Vite server

The files are rewritten on each run and ignored by Git. The demos also show a
bounded in-page log under **Developer config, relays & raw logs**.
