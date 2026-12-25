import { DappConnect, Rpc } from '@dapp-connect/sdk/evm';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';
import { parseConnectionPointer, type ConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

const uri = process.env.EXTERNAL_BUNKER_URI;
const timeoutMs = Number(process.env.EXTERNAL_TIMEOUT_MS ?? 30_000);
const delayMs = Number(process.env.EXTERNAL_DELAY_MS ?? 2_000);

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (!uri) {
  console.log('external-sdk: {"check":"sdk","status":"skipped","detail":{"needs":"EXTERNAL_BUNKER_URI"}}');
  process.exit(0);
}

let pointer: ConnectionPointer;
try {
  pointer = parseConnectionPointer(uri);
} catch (error) {
  console.log(`external-sdk: ${JSON.stringify({ check: 'sdk', status: 'failed', error: safeError(error) })}`);
  process.exit(1);
}

if (pointer.kind === 'nostrconnect') {
  console.log('external-sdk: {"check":"sdk","status":"skipped","detail":{"reason":"requires a signer-side bunker:// URI"}}');
  process.exit(0);
}

if (pointer.relays.some((relay) => {
  try {
    return !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(relay).hostname);
  } catch {
    return true;
  }
})) {
  await Bun.sleep(Number.isFinite(delayMs) ? Math.min(Math.max(delayMs, 250), 30_000) : 2_000);
}

const transport = new NostrConnection({ relays: pointer.relays });
const sdk = new DappConnect({
  secretKey: transport.secretKey,
  channel: transport,
  pairingTimeoutMs: timeoutMs,
  requestTimeoutMs: timeoutMs,
  authTimeoutMs: timeoutMs,
});

try {
  const state = await withTimeout(sdk.connect(pointer), 'SDK connect');
  await withTimeout(sdk.ping(), 'SDK ping');
  let chainId: string | undefined;
  let accounts: string[] | undefined;
  if (process.env.EXTERNAL_SDK_EVM === '1') {
    const rpc = new Rpc(sdk);
    chainId = await withTimeout(rpc.chainIdValue(), 'SDK eth_chainId');
    accounts = await withTimeout(rpc.accounts(), 'SDK eth_accounts');
  }
  console.log(`external-sdk: ${JSON.stringify({
    check: 'sdk',
    status: 'passed',
    detail: {
      relays: state.relays,
      evm: process.env.EXTERNAL_SDK_EVM === '1',
      chainId,
      accounts,
    },
  })}`);
} catch (error) {
  console.log(`external-sdk: ${JSON.stringify({ check: 'sdk', status: 'failed', error: safeError(error) })}`);
  process.exitCode = 1;
} finally {
  sdk.close();
  transport.close();
}
