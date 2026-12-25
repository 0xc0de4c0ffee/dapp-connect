import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const bin = process.env.RELAY_GO_BIN ??
  fileURLToPath(new URL('tests/relay/nostr-go/bin/nostr-relay', root));
const dataDir = fileURLToPath(new URL('tests/relay/nostr-go/data', root));
const database = fileURLToPath(new URL('tests/relay/nostr-go/data/nostr-relay.sqlite', root));
const port = Number(process.env.RELAY_GO_PORT ?? 4450);
const timeoutMs = Number(process.env.RELAY_GO_TIMEOUT_MS ?? 15_000);

if (!existsSync(bin)) {
  console.error(`relay-go: missing ${bin}`);
  console.error('relay-go: see tests/relay/nostr-go/README.md');
  process.exit(2);
}
mkdirSync(dataDir, { recursive: true });

const relay = spawn(bin, [
  '-addr', `127.0.0.1:${port}`,
  '-database', database,
], {
  env: {
    ...process.env,
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
    NOSTR_RELAY_NAME: process.env.NOSTR_RELAY_NAME ?? 'dapp-connect-go-relay-test',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});

async function waitForRelay(): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await Bun.sleep(100);
  }
  throw new Error('relay-go: timed out waiting for relay');
}

let code = 1;
try {
  await waitForRelay();
  const child = spawn('bun', ['run', 'tests/scripts/relay-session.ts'], {
    cwd: fileURLToPath(root),
    env: {
      ...process.env,
      RELAY_URL: `ws://127.0.0.1:${port}/`,
      RELAY_SESSION_PAYLOAD_REPEAT: process.env.RELAY_SESSION_PAYLOAD_REPEAT ?? '4000',
      RELAY_SESSION_BLOCK_REPEAT: process.env.RELAY_SESSION_BLOCK_REPEAT ?? '2000',
    },
    stdio: 'inherit',
  });
  code = await new Promise<number>((resolve) => child.on('exit', (value) => resolve(value ?? 1)));
} finally {
  relay.kill('SIGTERM');
  await new Promise((resolve) => relay.on('exit', resolve));
}
process.exit(code);
