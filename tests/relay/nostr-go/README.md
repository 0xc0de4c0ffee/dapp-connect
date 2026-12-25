# Alternative Go relay

Optional interoperability check against [`mattn/nostr-relay`](https://github.com/mattn/nostr-relay),
a Go relay built on `fiatjaf/relayer`. The binary and SQLite data stay untracked.

## Setup

```sh
mkdir -p tests/relay/nostr-go/bin tests/relay/nostr-go/data
curl -fL -o tests/relay/nostr-go/bin/nostr-relay \
  https://github.com/mattn/nostr-relay/releases/download/v0.0.267/nostr-relay-macOS-arm64
chmod +x tests/relay/nostr-go/bin/nostr-relay
```

Use the matching release asset for the host platform. Set `RELAY_GO_BIN` to use
a different binary.

## Run

```sh
bun run test:relay:go
```

The script starts the relay on `127.0.0.1:4450` with a SQLite database under
`tests/relay/nostr-go/data/`, runs the standard NIP-46 relay flows against it, and
stops the process. `RELAY_GO_PORT`, `RELAY_GO_TIMEOUT_MS`, and `RELAY_GO_BIN`
override defaults.

Do not point this at a public relay. The binary and data directory are
gitignored.
