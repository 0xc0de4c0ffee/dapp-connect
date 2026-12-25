/** Build, pin, and verify the deterministic Dapp Manifest used by the examples. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildDemoManifest,
  demoManifestRelativePath,
} from '../example/shared/demo-manifest.ts';
import { createDemoConfig, DEMO_EVM_METHODS } from '../example/shared/config.ts';

const root = resolve(import.meta.dir, '..');
const config = createDemoConfig();
const bundle = buildDemoManifest({
  chainId: config.chainNumber,
  address: config.contract,
  methods: DEMO_EVM_METHODS,
});
const localIpfsGateway = config.manifestGateways[0] ?? 'http://127.0.0.1:8080/ipfs/';
const localIpfsApi = 'http://127.0.0.1:5001';
const tacitGateways = config.manifestGateways.filter((gateway) =>
  !gateway.startsWith('http://127.0.0.1') && !gateway.startsWith('http://localhost'));

function manifestFiles(side: 'dapp' | 'wallet'): string {
  return join(root, 'example', side, 'public', 'manifest');
}

function build(): void {
  for (const side of ['dapp', 'wallet'] as const) {
    const directory = manifestFiles(side);
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(join(directory, 'blocks'), { recursive: true });
    writeFileSync(join(directory, 'envelope.cbor'), bundle.envelopeBytes);
    writeFileSync(join(directory, 'blocks', bundle.rootCid), bundle.rootBytes);
    for (const leaf of bundle.leaves) {
      writeFileSync(join(directory, 'blocks', leaf.cid), leaf.bytes);
    }
    writeFileSync(join(directory, 'manifest.json'), `${JSON.stringify({
      manifestCid: bundle.envelopeCid,
      rootCid: bundle.rootCid,
      envelope: bundle.envelope,
      root: bundle.root,
      blocks: Object.fromEntries(bundle.leaves.map((leaf) => [leaf.cid, {
        role: leaf.role,
        mediaType: leaf.mediaType,
        size: leaf.bytes.length,
        file: `blocks/${leaf.cid}`,
      }])),
      paths: {
        localDev: demoManifestRelativePath('http://localhost:5173/'),
        localBuild: demoManifestRelativePath('http://localhost:4173/dapp/'),
        githubPages: demoManifestRelativePath('https://0xc0de4c0ffee.github.io/dapp-connect/dapp/'),
        localEnvelope: '/dapp/manifest/envelope.cbor',
        localBlocks: '/dapp/manifest/blocks/',
        githubPagesEnvelope: '/dapp-connect/dapp/manifest/envelope.cbor',
        githubPagesBlocks: '/dapp-connect/dapp/manifest/blocks/',
      },
      gateways: {
        local: `${localIpfsGateway}<cid>`,
        tacit: tacitGateways.map((gateway) => `${gateway}<cid>`),
      },
    }, null, 2)}\n`);
  }
  console.log(JSON.stringify({
    built: true,
    manifestCid: bundle.envelopeCid,
    rootCid: bundle.rootCid,
    leaves: bundle.leaves.map((leaf) => ({ cid: leaf.cid, role: leaf.role, size: leaf.bytes.length })),
    directories: ['example/dapp/public/manifest', 'example/wallet/public/manifest'],
  }, null, 2));
}

function ipfsPost(path: string): string {
  const result = Bun.spawnSync([
    'curl', '-sS', '--max-time', '20', '-X', 'POST', `${localIpfsApi}${path}`,
  ]);
  if (result.exitCode !== 0) {
    throw new Error(`IPFS request failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

async function putBlock(bytes: Uint8Array, codec: 'raw' | 'dag-cbor', expected: string): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'dapp-manifest-'));
  try {
    const file = join(directory, 'block');
    writeFileSync(file, bytes);
    const result = Bun.spawnSync([
      'curl', '-sS', '--max-time', '20', '-X', 'POST',
      `${localIpfsApi}/api/v0/block/put?cid-codec=${codec}&pin=false`,
      '-F', `file=@${file}`,
    ]);
    if (result.exitCode !== 0) {
      throw new Error(`IPFS block put failed: ${result.stderr.toString()}`);
    }
    const body = JSON.parse(result.stdout.toString()) as { Key?: string; Message?: string };
    if (body.Key !== expected) {
      throw new Error(`IPFS returned unexpected CID ${body.Key ?? body.Message ?? '(none)'} for ${expected}`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function fetchBytes(url: string, timeoutMs = 8_000): Promise<{ status: number; bytes?: Uint8Array; error?: string }> {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { status: response.status };
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
  } catch (error) {
    return { status: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

function equalBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

async function checkGateway(base: string, label: string): Promise<{
  label: string;
  base: string;
  reachable: boolean;
  envelope: boolean;
  blocks: boolean;
  status: number;
  error?: string;
}> {
  const root = await fetchBytes(`${base}${bundle.envelopeCid}`);
  const rootOk = root.status === 200 && equalBytes(root.bytes, bundle.envelopeBytes);
  let blocksOk = false;
  let status = root.status;
  let error = root.error;
  if (rootOk) {
    const rootBlock = await fetchBytes(`${base}${bundle.rootCid}`);
    blocksOk = rootBlock.status === 200 && equalBytes(rootBlock.bytes, bundle.rootBytes);
    if (!blocksOk && status === 200) status = rootBlock.status || 0;
    if (rootBlock.error && !error) error = rootBlock.error;
    if (blocksOk) {
      for (const leaf of bundle.leaves) {
        const fetched = await fetchBytes(`${base}${leaf.cid}`);
        if (fetched.status !== 200 || !equalBytes(fetched.bytes, leaf.bytes)) {
          blocksOk = false;
          status = fetched.status;
          error = fetched.error;
          break;
        }
      }
    }
  }
  return {
    label,
    base,
    reachable: root.status !== 0,
    envelope: rootOk,
    blocks: blocksOk,
    status,
    ...(error === undefined ? {} : { error }),
  };
}

async function pin(): Promise<void> {
  build();
  await putBlock(bundle.envelopeBytes, 'dag-cbor', bundle.envelopeCid);
  await putBlock(bundle.rootBytes, 'dag-cbor', bundle.rootCid);
  for (const leaf of bundle.leaves) await putBlock(leaf.bytes, 'raw', leaf.cid);
  for (const cid of [bundle.rootCid, bundle.envelopeCid]) {
    const pin = ipfsPost(`/api/v0/pin/add?arg=${encodeURIComponent(cid)}`);
    if (!pin.includes(cid)) throw new Error(`IPFS pin add failed: ${pin}`);
  }
  console.log(JSON.stringify({
    pinned: true,
    api: localIpfsApi,
    manifestCid: bundle.envelopeCid,
    rootCid: bundle.rootCid,
    leaves: bundle.leaves.length,
  }));
}

async function check(): Promise<void> {
  const local = await checkGateway(localIpfsGateway, 'local-kubo');
  const tacit = [];
  for (const gateway of tacitGateways) {
    tacit.push(await checkGateway(gateway, gateway.includes('api.tacit.finance') ? 'tacit-api' : 'tacit-fallback'));
  }
  const summary = { manifestCid: bundle.envelopeCid, rootCid: bundle.rootCid, local, tacit };
  console.log(JSON.stringify(summary, null, 2));
  if (!local.envelope || !local.blocks) process.exitCode = 1;
}

const command = process.argv[2] ?? 'build';
if (command === 'build') build();
else if (command === 'pin') await pin();
else if (command === 'check') await check();
else if (command === 'all') { await pin(); await check(); }
else throw new Error(`Unknown manifest command: ${command}`);
