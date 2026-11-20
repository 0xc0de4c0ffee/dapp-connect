import { NostrConnection, createBunkerUri, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';
import {
  EvmConnector, DappConnect, DappConnectWallet, manifestCid, type EvmAccessManifest,
} from '@dapp-connect/sdk/evm';
import { Rpc } from '@dapp-connect/sdk';

const relays = ['wss://relay.example'];
const evmAddress = '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';

// Wallet side: NIP-46 transport plus application-owned signing/EVM policy.
const signerKey = generateSecretKey();
const signerTransport = new NostrConnection({ secretKey: signerKey, relays });
const wallet = new DappConnectWallet({
  secretKey: signerKey,
  channel: signerTransport,
  relays: signerTransport.relays,
});

const userKey = generateSecretKey();
wallet.handle('get_public_key', () => getPublicKey(userKey));
wallet.handle('sign_event', async ([template]) => {
  if (!template) throw new Error('Missing event template');
  const { finalizeEvent } = await import('nostr-tools');
  return JSON.stringify(finalizeEvent(JSON.parse(template), userKey));
});
wallet.handleEvm('eth_accounts', () => [evmAddress]);
wallet.handleEvm('eth_chainId', () => '0x1');
wallet.handle('evm_manifest', ([raw]) => {
  const { manifest } = JSON.parse(raw ?? '{}') as { manifest?: unknown };
  // The wallet verifies/display the dapp-provided ABI context before acking.
  return JSON.stringify({ cid: manifestCid(manifest as EvmAccessManifest), accepted: true });
});
wallet.handleEvm('eth_estimateGas', () => '0x5208');
wallet.handleEvm('eth_sendTransaction', () => `0x${'ab'.repeat(32)}`);
wallet.handleEvm('personal_sign', async (params) => {
  if (!Array.isArray(params) || typeof params[0] !== 'string') throw new Error('Invalid personal_sign');
  // Obtain approval and use the wallet's account key here; keys never enter transport state.
  return `0x${'11'.repeat(65)}`;
});

const pointer = parseConnectionPointer(createBunkerUri({
  remoteSignerSecretKey: signerKey,
  relays,
  secret: 'one-time-pairing-secret',
}));
await wallet.accept(pointer);

// Dapp side: the same NIP-46 connection carries Nostr and EVM requests.
const clientTransport = new NostrConnection({ relays });
const client = new DappConnect({
  secretKey: generateSecretKey(),
  channel: clientTransport,
  permissions: ['get_public_key', 'sign_event:1', 'eth_accounts', 'eth_chainId', 'personal_sign'],
  metadata: { name: 'Example client' },
});
await client.connect(pointer);

const userPubkey = await client.client.getPublicKey();
const accounts = await client.accounts();
const chainId = await client.chainId();
const signature = await client.request<string>({
  method: 'personal_sign',
  params: ['0x6869', accounts[0]],
});

// ABI-level context: the dapp provides the manifest/ABI; actions stay eth_*.
const connector = new EvmConnector(client, chainId);
await connector.announce({
  v: 1,
  chainId,
  contracts: [{
    address: evmAddress,
    name: 'Example token',
    standard: 'erc20',
    functions: [
      { signature: 'balanceOf(address)', kind: 'read' },
      { signature: 'transfer(address,uint256)', kind: 'write' },
    ],
  }],
});
const call = {
  contract: evmAddress,
  function: 'transfer(address,uint256)',
  args: [evmAddress, '1000'],
  chainId,
};
const encoded = connector.encode(call);
const rpc = new Rpc(client, chainId);
await rpc.estimateGas(call);
const hash = await rpc.sendTransaction(call);
console.log({ userPubkey, chainId, signature, data: encoded.data, hash });

await client.logout();
clientTransport.close();
signerTransport.close();
