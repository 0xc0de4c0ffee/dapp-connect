import { WalletConnectRelayClient } from '../relay/walletconnect/client.ts';
import { Core } from '@walletconnect/core';
import { Session, Transport, parseConnectorUri } from 'dapp-connect';
import { parseConnectionPointer, NostrConnectClient } from '@dapp-connect/sdk/nostrconnect';
import { randomId } from 'dapp-connect/shared';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';

interface CheckResult {
  check: string;
  status: 'passed' | 'skipped' | 'failed';
  detail?: Record<string, unknown>;
  error?: string;
}

const results: CheckResult[] = [];
const timeoutMs = Number(process.env.EXTERNAL_TIMEOUT_MS ?? 30_000);
const delayMs = Number(process.env.EXTERNAL_DELAY_MS ?? 2_000);

async function pace(targets: readonly string[]): Promise<void> {
  if (!targets.some((target) => !isLocalRelay(target))) return;
  await Bun.sleep(Number.isFinite(delayMs) ? Math.min(Math.max(delayMs, 250), 30_000) : 2_000);
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function relays(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function checkNip46(): Promise<void> {
  const uri = process.env.EXTERNAL_BUNKER_URI;
  if (!uri) {
    results.push({ check: 'nip46', status: 'skipped', detail: { needs: 'EXTERNAL_BUNKER_URI' } });
    return;
  }
  const pointer = parseConnectionPointer(uri);
  if (pointer.kind === 'nostrconnect') {
    results.push({
      check: 'nip46', status: 'skipped',
      detail: { reason: 'nostrconnect:// requires this side to be the signer; use a bunker:// URI' },
    });
    return;
  }
  await pace(pointer.relays);
  const transport = new NostrConnection({ relays: pointer.relays, debug: () => {} });
  const client = new NostrConnectClient({
    secretKey: transport.secretKey,
    channel: transport,
    pairingTimeoutMs: timeoutMs,
    requestTimeoutMs: timeoutMs,
    authTimeoutMs: timeoutMs,
  });
  try {
    await withTimeout(client.connect(pointer), 'NIP-46 connect');
    const state = client.state;
    const userPubkey = await withTimeout(client.getPublicKey(), 'NIP-46 get_public_key');
    await withTimeout(client.ping(), 'NIP-46 ping');
    let signedEventId: string | undefined;
    if (process.env.EXTERNAL_SIGN_CONTENT) {
      const event = await withTimeout(client.signEvent({
        kind: 1,
        created_at: Math.floor(Date.now() / 1_000),
        tags: [],
        content: process.env.EXTERNAL_SIGN_CONTENT,
      }), 'NIP-46 sign_event');
      signedEventId = event.id;
    }
    await withTimeout(client.logout(), 'NIP-46 logout');
    const diagnostics = transport.diagnostics();
    results.push({
      check: 'nip46', status: 'passed',
      detail: {
        kind: pointer.kind,
        relays: state?.relays,
        userPubkey,
        signedEventId,
        relayDiagnostics: diagnostics.map((item) => ({
          relay: item.relay, publishes: item.publishes, failures: item.failures,
        })),
      },
    });
  } catch (error) {
    results.push({ check: 'nip46', status: 'failed', error: safeError(error) });
  } finally {
    client.close();
    transport.close();
  }
}

async function checkErcx(): Promise<void> {
  const uri = process.env.EXTERNAL_ERCX_URI;
  if (!uri) {
    results.push({ check: 'ercx', status: 'skipped', detail: { needs: 'EXTERNAL_ERCX_URI' } });
    return;
  }
  let session: Session | undefined;
  let transport: Transport | undefined;
  try {
    const parsed = parseConnectorUri(uri);
    const localRelays = process.env.EXTERNAL_ERCX_RELAYS
      ? relays(process.env.EXTERNAL_ERCX_RELAYS)
      : parsed.relays;
    await pace(localRelays);
    transport = new Transport({
      relays: localRelays,
      envelope: parsed.envelope,
      ...(parsed.retention === undefined ? {} : { retention: parsed.retention }),
      debug: () => {},
    });
    session = new Session({
      channel: transport,
      publicKey: transport.publicKey,
      role: 'external-check',
      relays: localRelays,
      chainId: parsed.chainId,
      profile: parsed.scheme,
      envelope: parsed.envelope,
      ...(parsed.retention === undefined ? {} : { retention: parsed.retention }),
    });
    await withTimeout(session.accept(uri), 'ERC-X accept');
    await withTimeout(session.ping(), 'ERC-X ping');
    const state = session.state;
    results.push({
      check: 'ercx', status: 'passed',
      detail: {
        envelope: state.envelope,
        retention: state.retention,
        chainId: state.chainId,
        relays: state.relays,
        remotePubkey: state.remotePubkey,
      },
    });
  } catch (error) {
    results.push({ check: 'ercx', status: 'failed', error: safeError(error) });
  } finally {
    await session?.close().catch(() => undefined);
    transport?.close();
  }
}

async function checkRelayAuth(): Promise<void> {
  const relay = process.env.EXTERNAL_RELAY_URL;
  if (!relay) {
    results.push({ check: 'relay-auth', status: 'skipped', detail: { needs: 'EXTERNAL_RELAY_URL' } });
    return;
  }
  await pace([relay]);
  const transport = new NostrConnection({ relays: [relay], debug: () => {} });
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = transport.subscribe(() => {});
    await withTimeout(transport.ready(), 'relay subscription readiness');
    await withTimeout(transport.send(transport.publicKey, JSON.stringify({
      id: randomId(), result: 'external-auth-probe',
    }), relays(relay)), 'relay publish');
    results.push({
      check: 'relay-auth', status: 'passed',
      detail: { relay, diagnostics: transport.diagnostics() },
    });
  } catch (error) {
    results.push({ check: 'relay-auth', status: 'failed', error: safeError(error) });
  } finally {
    unsubscribe?.();
    transport.close();
  }
}

async function checkMultiRelay(): Promise<void> {
  const configured = process.env.EXTERNAL_RELAYS;
  if (!configured) {
    results.push({ check: 'multi-relay', status: 'skipped', detail: { needs: 'EXTERNAL_RELAYS (comma-separated)' } });
    return;
  }
  const targets = relays(configured);
  await pace(targets);
  const transport = new NostrConnection({ relays: targets, debug: () => {} });
  try {
    await withTimeout(transport.send(transport.publicKey, JSON.stringify({
      id: randomId(), result: 'external-multi-relay-probe',
    })), 'multi-relay publish');
    const diagnostics = transport.diagnostics();
    const succeeded = diagnostics.filter((item) => item.failures === 0 && item.publishes > 0).length;
    results.push({
      check: 'multi-relay',
      status: succeeded > 0 ? 'passed' : 'failed',
      detail: {
        targets,
        succeeded,
        failed: diagnostics.filter((item) => item.failures > 0).length,
        diagnostics,
      },
    });
  } catch (error) {
    results.push({ check: 'multi-relay', status: 'failed', error: safeError(error) });
  } finally {
    transport.close();
  }
}

function isLocalRelay(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

async function checkWalletConnect(): Promise<void> {
  const configured = process.env.WC_RELAY_URL;
  const base = configured ?? 'wss://relay.walletconnect.org';
  const local = isLocalRelay(base);
  const projectId = process.env.WC_PROJECT_ID;
  if (!local && !projectId) {
    results.push({
      check: 'walletconnect-relay', status: 'skipped',
      detail: { needs: 'WC_PROJECT_ID for a hosted relay, or a localhost WC_RELAY_URL' },
    });
    return;
  }
  let client: WalletConnectRelayClient | undefined;
  let core: Awaited<ReturnType<typeof Core.init>> | undefined;
  try {
    await pace([base]);
    const topic = randomId();
    if (local) {
      client = await withTimeout(WalletConnectRelayClient.connect({ url: base, timeoutMs }), 'WC relay connect');
      const subscription = await withTimeout(client.subscribe(topic), 'WC relay subscribe');
      await withTimeout(client.request('irn_unsubscribe', { id: subscription, topic }), 'WC relay unsubscribe');
    } else {
      core = await withTimeout(Core.init({
        projectId: projectId!,
        relayUrl: base,
        logger: 'error',
        customStoragePrefix: `dapp-connect-external-${randomId()}`,
        telemetryEnabled: false,
      }), 'WalletConnect Core IRN authentication');
      await withTimeout(core.relayer.subscribe(topic), 'IRN subscribe');
      await withTimeout(core.relayer.unsubscribe(topic, { relay: { protocol: 'irn' } }), 'IRN unsubscribe');
    }
    results.push({
      check: 'walletconnect-relay', status: 'passed',
      detail: {
        relay: base,
        authenticated: !local,
        client: local ? 'development relay client' : '@walletconnect/core',
        note: 'Full session flow runs in the paired demos; independent SDK interoperability remains external.',
      },
    });
  } catch (error) {
    results.push({ check: 'walletconnect-relay', status: 'failed', error: safeError(error) });
  } finally {
    client?.close();
    await core?.relayer.transportClose().catch(() => undefined);
  }
}

await checkNip46();
await checkErcx();
await checkRelayAuth();
await checkMultiRelay();
await checkWalletConnect();

for (const result of results) {
  console.log(`external: ${JSON.stringify(result)}`);
}
const failed = results.filter((item) => item.status === 'failed');
console.log(`external: summary ${JSON.stringify({
  passed: results.filter((item) => item.status === 'passed').length,
  skipped: results.filter((item) => item.status === 'skipped').length,
  failed: failed.length,
})}`);
if (failed.length) process.exit(1);
