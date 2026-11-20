import { expect, test } from 'bun:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  manifestEip712Digest,
  manifestSigningMessage,
  verifyManifestSignature,
  verifyManifestSignatures,
  verifyNostrManifestSignature,
  type Address,
  type Erc1271Request,
  type Signature,
} from '@dapp-connect/sdk/manifest';

const ROOT_CID = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
const SIGNER = 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
const NOSTR_SIGNATURE =
  '62a2ae704e3a7b2f6d85972571ee89432fd14226d1781dff4668739b8f2b3d80d93b054378a85372f003f22e72484077792cb2e4b1ec6206ed8e36c4303c74a6';

type NostrSignature = Extract<Signature, { type: 'nostr' }>;
const nostr: NostrSignature = { type: 'nostr', signer: SIGNER, signature: NOSTR_SIGNATURE };

function ethereumAccount() {
  const secret = hexToBytes('0101010101010101010101010101010101010101010101010101010101010101');
  const publicKey = secp256k1.getPublicKey(secret, false);
  const address = `0x${bytesToHex(keccak_256(publicKey.subarray(1))).slice(-40)}` as Address;
  return { secret, address };
}

function signEip712(rootCid: string, chainId: number | undefined, secret: Uint8Array): `0x${string}` {
  const digest = manifestEip712Digest(rootCid, chainId);
  const recovered = secp256k1.sign(digest, secret, { prehash: false, format: 'recovered' });
  const rsv = new Uint8Array(65);
  rsv.set(recovered.subarray(1), 0);
  rsv[64] = 27 + recovered[0]!;
  return `0x${bytesToHex(rsv)}`;
}

test('documented Nostr test vector verifies over the root CID statement', async () => {
  expect(manifestSigningMessage(ROOT_CID)).toBe(`ercx-manifest-v1:${ROOT_CID}`);
  expect(verifyNostrManifestSignature(nostr, ROOT_CID)).toBe(true);
  const verified = await verifyManifestSignature(nostr, ROOT_CID);
  expect(verified.method).toBe('nostr');
});

test('Nostr signatures reject wrong root, signer, and signature', async () => {
  expect(verifyNostrManifestSignature(nostr, 'bafkreigfh5bftxwq437zoshoqnt64ice5gpp746572eyzhlikgiix4or6y'))
    .toBe(false);
  expect(verifyNostrManifestSignature({ ...nostr, signer: '00'.repeat(32) } as NostrSignature, ROOT_CID))
    .toBe(false);
  expect(verifyNostrManifestSignature({ ...nostr, signature: '00'.repeat(64) } as NostrSignature, ROOT_CID))
    .toBe(false);
  await expect(verifyManifestSignature({ ...nostr, signature: '00'.repeat(64) } as Signature, ROOT_CID))
    .rejects.toThrow('Nostr');
});

test('Ethereum EOA signatures recover the EIP-712 signer', async () => {
  const { secret, address } = ethereumAccount();
  const signature: Signature = {
    type: 'ethereum',
    signer: address,
    signature: signEip712(ROOT_CID, undefined, secret),
  };
  expect((await verifyManifestSignature(signature, ROOT_CID)).method).toBe('eoa');

  const withChain: Signature = {
    type: 'ethereum',
    signer: address,
    signature: signEip712(ROOT_CID, 1, secret),
    chainId: 1,
  };
  expect((await verifyManifestSignature(withChain, ROOT_CID)).method).toBe('eoa');
});

test('Ethereum signatures reject the wrong signer and wrong chain domain', async () => {
  const { secret } = ethereumAccount();
  const wrongSigner: Signature = {
    type: 'ethereum',
    signer: '0x1111111111111111111111111111111111111111',
    signature: signEip712(ROOT_CID, undefined, secret),
  };
  await expect(verifyManifestSignature(wrongSigner, ROOT_CID)).rejects.toThrow('Ethereum');

  const { address } = ethereumAccount();
  const chainOne: Signature = {
    type: 'ethereum',
    signer: address,
    signature: signEip712(ROOT_CID, 1, secret),
    chainId: 1,
  };
  const replayed: Signature = { ...chainOne, chainId: 2 };
  await expect(verifyManifestSignature(replayed, ROOT_CID)).rejects.toThrow('Ethereum');

  // High-s (malleable) EOA signatures are rejected.
  const valid = hexToBytes(chainOne.signature.slice(2));
  const r = valid.subarray(0, 32);
  let s = 0n;
  for (const byte of valid.subarray(32, 64)) s = (s << 8n) | BigInt(byte);
  const highS = secp256k1.Point.Fn.ORDER - s;
  const malleable = new Uint8Array(65);
  malleable.set(r, 0);
  let rest = highS;
  for (let index = 63; index >= 32; index--) {
    malleable[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  malleable[64] = valid[64]! === 27 ? 28 : 27;
  await expect(verifyManifestSignature({
    ...chainOne,
    signature: `0x${bytesToHex(malleable)}` as `0x${string}`,
  }, ROOT_CID)).rejects.toThrow('Ethereum');
});

test('ERC-1271 uses the injected verifier without network access', async () => {
  const { address } = ethereumAccount();
  const signature: Signature = {
    type: 'ethereum',
    signer: address,
    signature: `0x${'11'.repeat(65)}`,
    chainId: 137,
  };
  let request: Erc1271Request | undefined;
  const verified = await verifyManifestSignature(signature, ROOT_CID, {
    erc1271: {
      isValidSignature: (input) => {
        request = input;
        return true;
      },
    },
  });
  expect(verified.method).toBe('erc1271');
  expect(request?.chainId).toBe(137);
  expect(request?.signer).toBe(address);
  expect(request?.rootCid).toBe(ROOT_CID);
  expect(request?.digestHex).toBe(`0x${bytesToHex(manifestEip712Digest(ROOT_CID, 137))}`);

  await expect(verifyManifestSignature(signature, ROOT_CID)).rejects.toThrow('Ethereum');
  await expect(verifyManifestSignature(signature, ROOT_CID, {
    erc1271: { isValidSignature: () => false },
  })).rejects.toThrow('Ethereum');
});

test('one invalid entry rejects the envelope signature set', async () => {
  const envelope = {
    version: 1 as const,
    root: { '/': ROOT_CID },
    signatures: [nostr, { ...nostr, signature: '00'.repeat(64) } as Signature],
  };
  await expect(verifyManifestSignatures(envelope, ROOT_CID)).rejects.toThrow('Nostr');
  expect(await verifyManifestSignatures({
    version: 1,
    root: { '/': ROOT_CID },
    signatures: [nostr],
  }, ROOT_CID)).toHaveLength(1);
  expect(await verifyManifestSignatures({ version: 1, root: { '/': ROOT_CID } }, ROOT_CID)).toEqual([]);
  await expect(verifyManifestSignatures(envelope, 'bafkreigfh5bftxwq437zoshoqnt64ice5gpp746572eyzhlikgiix4or6y'))
    .rejects.toThrow('does not match');
});
