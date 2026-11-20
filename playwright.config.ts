import { defineConfig, devices } from '@playwright/test';

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be a valid TCP port`);
  }
  return value;
}

const localWallet = process.env.DEMO_WALLET_URL === undefined;
const dappPort = port('PW_DAPP_PORT', 5173);
const walletPort = localWallet ? port('PW_WALLET_PORT', 5174) : 5174;
if (dappPort === 4444 || dappPort === 4445) {
  throw new Error('PW_DAPP_PORT must not collide with a local relay port');
}
if (localWallet && walletPort === dappPort) {
  throw new Error('PW_DAPP_PORT and PW_WALLET_PORT must differ');
}
// Reuse only when explicitly requested; otherwise an occupied port must fail
// instead of silently running the suite against an unrelated local server.
const reuseExistingServer = process.env.PW_REUSE_SERVER === '1';

const servers: Array<{
  command: string;
  url?: string;
  port?: number;
  reuseExistingServer: boolean;
  timeout: number;
}> = [
  {
    command: 'bun run relay',
    port: 4444,
    reuseExistingServer,
    timeout: 30_000,
  },
  {
    command: 'bun run relay:wc',
    port: 4445,
    reuseExistingServer,
    timeout: 30_000,
  },
  {
    command: `bunx vite --config example/dapp/vite.config.ts --port ${dappPort} --strictPort`,
    url: `http://localhost:${dappPort}`,
    reuseExistingServer,
    timeout: 30_000,
  },
];

// An explicit wallet URL is external; do not start a local wallet server.
if (localWallet) {
  servers.push({
    command: `bunx vite --config example/wallet/vite.config.ts --port ${walletPort} --strictPort`,
    url: `http://localhost:${walletPort}`,
    reuseExistingServer,
    timeout: 30_000,
  });
}

export default defineConfig({
  testDir: './ui-tests',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${dappPort}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: servers,
});
