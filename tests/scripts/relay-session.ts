import { startNostrRelay } from '../relay/nostr/relay.ts';
import { finalizeEvent, verifyEvent } from 'nostr-tools';
import { BunkerSigner } from 'nostr-tools/nip46';
import { SimplePool } from 'nostr-tools/pool';
import { NostrConnectClient, RemoteSigner, createBunkerUri, createNostrConnectUri, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import { DappConnect } from '@dapp-connect/sdk/evm';
import { DappConnectWallet } from '@dapp-connect/sdk/evm';
import { BlockExchange, serveBlocks } from '@dapp-connect/sdk/ipld';
import { NostrConnection } from '@dapp-connect/sdk/nostrconnect';

const externalRelay = process.env.RELAY_URL;
const relay = externalRelay === undefined ? startNostrRelay({ port: 0 }) : undefined;
const url = externalRelay ?? relay!.url;
const payloadRepeat = Number(process.env.RELAY_SESSION_PAYLOAD_REPEAT ?? 60_000);
const blockRepeat = Number(process.env.RELAY_SESSION_BLOCK_REPEAT ?? 40_000);
if (!Number.isSafeInteger(payloadRepeat) || payloadRepeat < 1 ||
    !Number.isSafeInteger(blockRepeat) || blockRepeat < 1) {
  throw new Error('relay: payload repeat is invalid');
}

async function directPair(): Promise<void> {
  const signerKey = generateSecretKey();
  const userKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays: [url],
  }));
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [url] });
  const signer = new RemoteSigner({ secretKey: signerKey, channel: signerTransport, relays: [url] });
  signer.handle('get_public_key', () => getPublicKey(userKey));
  await signer.accept(pointer);
  const clientTransport = new NostrConnection({ relays: [url] });
  const client = new NostrConnectClient({ secretKey: clientTransport.secretKey, channel: clientTransport });
  await client.connect(pointer);
  await client.ping();
  if (await client.getPublicKey() !== getPublicKey(userKey)) throw new Error('Wrong user key');
  await client.logout();
  clientTransport.close();
  signerTransport.close();
}

async function referenceSigner(): Promise<void> {
  const signerKey = generateSecretKey();
  const userKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays: [url],
  }));
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [url] });
  const signer = new RemoteSigner({ secretKey: signerKey, channel: signerTransport, relays: [url] });
  signer.handle('get_public_key', () => getPublicKey(userKey));
  signer.handle('sign_event', ([template]) =>
    JSON.stringify(finalizeEvent(JSON.parse(template!), userKey)));
  await signer.accept(pointer);

  const pool = new SimplePool({ enableReconnect: false });
  const reference = BunkerSigner.fromBunker(generateSecretKey(), {
    relays: [url], pubkey: getPublicKey(signerKey), secret: null,
  }, { pool, skipSwitchRelays: true });
  try {
    await reference.connect({ name: 'reference client' });
    await reference.ping();
    if (await reference.getPublicKey() !== getPublicKey(userKey)) {
      throw new Error('reference signer returned the wrong user key');
    }
    const event = await reference.signEvent({
      kind: 1, created_at: Math.floor(Date.now() / 1_000), tags: [], content: 'reference',
    });
    if (!verifyEvent(event)) throw new Error('reference signer returned an invalid event');
    await reference.logout();
  } finally {
    await reference.close();
    signer.close();
    signerTransport.close();
    pool.close([url]);
  }
}

async function directReverse(): Promise<void> {
  const signerKey = generateSecretKey();
  const clientKey = generateSecretKey();
  const pointer = parseConnectionPointer(createNostrConnectUri({
    clientSecretKey: clientKey, relays: [url], secret: 'direct-reverse',
  }));
  const clientTransport = new NostrConnection({ secretKey: clientKey, relays: [url] });
  const client = new NostrConnectClient({ secretKey: clientKey, channel: clientTransport });
  const connecting = client.connect(pointer);
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [url] });
  const signer = new RemoteSigner({ secretKey: signerKey, channel: signerTransport, relays: [url] });
  await signer.accept(pointer);
  await connecting;
  await client.ping();
  await client.logout();
  clientTransport.close();
  signerTransport.close();
}

async function evmPayload(): Promise<void> {
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays: [url],
  }));
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [url] });
  const wallet = new DappConnectWallet({
    secretKey: signerKey, channel: signerTransport, relays: [url],
  });
  const bytecode = '0x' + '60'.repeat(payloadRepeat);
  wallet.handleEvm('eth_chainId', () => '0x1');
  wallet.handleEvm('eth_getCode', () => bytecode);
  await wallet.accept(pointer);

  const clientTransport = new NostrConnection({ relays: [url] });
  const dapp = new DappConnect({
    secretKey: clientTransport.secretKey,
    channel: clientTransport,
    permissions: ['eth_chainId', 'eth_getCode'],
  });
  await dapp.connect(pointer);
  if (await dapp.chainId() !== '0x1') throw new Error('Wrong EVM chain');
  if (await dapp.request<string>({ method: 'eth_getCode', params: ['0xabc', 'latest'] }) !== bytecode) {
    throw new Error('EVM result mismatch');
  }
  dapp.close();
  wallet.close();
  clientTransport.close();
  signerTransport.close();
}

async function blockExchange(): Promise<void> {
  const signerKey = generateSecretKey();
  const pointer = parseConnectionPointer(createBunkerUri({
    remoteSignerSecretKey: signerKey, relays: [url],
  }));
  const signerTransport = new NostrConnection({ secretKey: signerKey, relays: [url] });
  const wallet = new DappConnectWallet({ secretKey: signerKey, channel: signerTransport, relays: [url] });
  const walletBlocks = new BlockExchange();
  serveBlocks(wallet, walletBlocks);
  await wallet.accept(pointer);

  const clientTransport = new NostrConnection({ relays: [url] });
  const dapp = new DappConnect({ secretKey: clientTransport.secretKey, channel: clientTransport });
  await dapp.connect(pointer);

  const payload = new TextEncoder().encode('0x' + '60'.repeat(blockRepeat));
  const cid = walletBlocks.put(payload).text;
  const block = await new BlockExchange(undefined, dapp).requestBlock(cid);
  if (new TextDecoder().decode(block) !== new TextDecoder().decode(payload)) {
    throw new Error('Block exchange mismatch');
  }

  dapp.close();
  wallet.close();
  clientTransport.close();
  signerTransport.close();
}

try {
  await directPair();
  console.log('relay: direct bunker pair passed');
  await referenceSigner();
  console.log('relay: nostr-tools BunkerSigner passed');
  await directReverse();
  console.log('relay: direct reverse pair passed');
  await evmPayload();
  console.log('relay: DappConnect EVM payload passed');
  await blockExchange();
  console.log('relay: ipld_get exchange passed');
} finally {
  if (relay) {
    console.log(`relay: stats ${JSON.stringify(relay.stats())}`);
    relay.close();
  }
}
