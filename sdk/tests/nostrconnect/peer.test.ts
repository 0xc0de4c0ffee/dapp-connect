import { expect, test } from 'bun:test';
import { NostrConnectPeer, generateSecretKey, getPublicKey, parseConnectionPointer } from '@dapp-connect/sdk/nostrconnect';

const relays = ['wss://relay.example'];

test('role-neutral peer prepares client and signer invitations', async () => {
  const clientKey = generateSecretKey();
  const client = new NostrConnectPeer({
    pairing: 'client',
    relays,
    secretKey: clientKey,
    metadata: { name: 'Example dapp', url: 'https://example.com' },
    permissions: ['eth_accounts', 'eth_chainId'],
  });
  const clientPointer = parseConnectionPointer(await client.prepare());
  expect(clientPointer.kind).toBe('nostrconnect');
  if (clientPointer.kind !== 'nostrconnect') throw new Error('wrong pointer');
  expect(clientPointer.clientPubkey).toBe(getPublicKey(clientKey));
  expect(clientPointer.permissions).toEqual(['eth_accounts', 'eth_chainId']);
  expect(clientPointer.metadata?.name).toBe('Example dapp');
  client.close();

  const signerKey = generateSecretKey();
  const signer = new NostrConnectPeer({
    pairing: 'signer', relays, secretKey: signerKey,
  });
  const signerPointer = parseConnectionPointer(await signer.prepare());
  expect(signerPointer.kind).toBe('bunker');
  if (signerPointer.kind !== 'bunker') throw new Error('wrong pointer');
  expect(signerPointer.remoteSignerPubkey).toBe(getPublicKey(signerKey));
  expect(signerPointer.secret).toBeDefined();
  signer.close();
});
