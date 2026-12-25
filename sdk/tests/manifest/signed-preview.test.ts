import { expect, test } from 'bun:test';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DAG_CBOR_CODEC, cidBase32, createCid } from '@dapp-connect/sdk/ipld';
import {
  encodeManifestEnvelope,
  encodeManifestRoot,
  loadManifestPresentation,
  loadSignedManifestPresentation,
  manifestEnvelopeCid,
  manifestRootCid,
  manifestSigningMessage,
  type ManifestEnvelope,
  type ManifestRoot,
  type Signature,
} from '@dapp-connect/sdk/manifest';

const UTF8 = new TextEncoder();
const secretKey = new Uint8Array(32).fill(7);
const pubkey = bytesToHex(schnorr.getPublicKey(secretKey));

const root: ManifestRoot = { version: 1, name: 'Signed Example', updatedAt: 0 };
const rootCid = manifestRootCid(root);
const rootBytes = encodeManifestRoot(root);

function sign(rootCidValue: string): Signature {
  const digest = sha256(UTF8.encode(manifestSigningMessage(rootCidValue)));
  return {
    signer: `nostr:1237:${pubkey}`,
    signature: bytesToHex(schnorr.sign(digest, secretKey)),
  };
}

function resolverFor(envelope: ManifestEnvelope) {
  const envelopeCid = manifestEnvelopeCid(envelope);
  const blocks = new Map<string, Uint8Array>([
    [envelopeCid, encodeManifestEnvelope(envelope)],
    [rootCid, rootBytes],
  ]);
  return {
    manifest: envelopeCid,
    cidResolver: async (cid: string) => {
      const bytes = blocks.get(cid);
      if (!bytes) throw new Error(`unexpected CID ${cid}`);
      return bytes;
    },
  };
}

test('signed preview verifies every signature and stays unverified context', async () => {
  const envelope: ManifestEnvelope = { version: 1, root: { '/': rootCid }, signatures: [sign(rootCid)] };
  const preview = await loadSignedManifestPresentation(resolverFor(envelope));
  expect(preview.rootCid).toBe(rootCid);
  expect(preview.signatures).toHaveLength(1);
  expect(preview.signatures[0]!.method).toBe('nostr');
  expect(preview.signatures[0]!.signature.signer).toBe(`nostr:1237:${pubkey}`);
  expect(preview.root.name).toBe('Signed Example');
  expect(preview.presentation.metadata).toBe('unverified');
  expect(preview.presentation.authorization).toBe('never');
});

test('unsigned envelope previews but signed preview rejects', async () => {
  const envelope: ManifestEnvelope = { version: 1, root: { '/': rootCid } };
  const options = resolverFor(envelope);
  const preview = await loadManifestPresentation(options);
  expect(preview.root.name).toBe('Signed Example');
  await expect(loadSignedManifestPresentation(options))
    .rejects.toThrow('has no signatures');
});

test('one invalid signature among two rejects the signed preview', async () => {
  const envelope: ManifestEnvelope = {
    version: 1, root: { '/': rootCid },
    signatures: [
      sign(rootCid),
      { signer: `nostr:1237:${pubkey}`, signature: '00'.repeat(64) },
    ],
  };
  await expect(loadSignedManifestPresentation(resolverFor(envelope)))
    .rejects.toThrow('invalid');
});

test('a signature over a different root rejects the signed preview', async () => {
  const wrongRoot: ManifestRoot = { version: 1, name: 'Other', updatedAt: 0 };
  const envelope: ManifestEnvelope = {
    version: 1, root: { '/': rootCid },
    signatures: [sign(manifestRootCid(wrongRoot))],
  };
  await expect(loadSignedManifestPresentation(resolverFor(envelope)))
    .rejects.toThrow('invalid');
});

test('display and signed previews both refuse inline JSON wrappers', async () => {
  const wrapper = JSON.stringify({
    envelope: { version: 1, root: { '/': rootCid }, signatures: [sign(rootCid)] },
    root,
  });
  const bytes = UTF8.encode(wrapper);
  const manifest = cidBase32(createCid(bytes, DAG_CBOR_CODEC));
  const requested: string[] = [];
  const options = {
    manifest,
    cidResolver: async (cid: string) => {
      requested.push(cid);
      if (cid !== manifest) throw new Error('unexpected root fetch');
      return { bytes, mediaType: 'application/json' };
    },
  };
  await expect(loadManifestPresentation(options))
    .rejects.toThrow('media type');
  await expect(loadSignedManifestPresentation(options))
    .rejects.toThrow('media type');
  expect(requested).toEqual([manifest, manifest]);
});


test('signed preview applies optional trusted origin and signer allowlists', async () => {
  const envelope: ManifestEnvelope = { version: 1, root: { '/': rootCid }, signatures: [sign(rootCid)] };
  const resolver = resolverFor(envelope);
  const located = {
    ...resolver,
    connectorOrigin: 'https://app.example',
    manifest: './manifest.cbor',
  };
  const transport = {
    manifest: resolver.manifest,
    cidResolver: resolver.cidResolver,
  };
  const body = () => new Uint8Array(encodeManifestEnvelope(envelope)).buffer as ArrayBuffer;
  const root = await loadSignedManifestPresentation({
    ...located,
    fetch: async () => new Response(body(), {
      headers: { 'content-type': 'application/cbor' }, status: 200,
    }),
    trustedOrigin: 'https://app.example',
    trustedSigners: [`nostr:1237:${pubkey}`],
  });
  expect(root.signatures).toHaveLength(1);
  await expect(loadSignedManifestPresentation({
    ...located,
    fetch: async () => new Response(body(), {
      headers: { 'content-type': 'application/cbor' }, status: 200,
    }),
    trustedOrigin: 'https://other.example',
  })).rejects.toThrow('origin');
  await expect(loadSignedManifestPresentation({
    ...transport,
    trustedOrigin: 'https://app.example',
  })).rejects.toThrow('origin');
  await expect(loadSignedManifestPresentation({
    ...transport,
    trustedSigners: [`nostr:1237:${'00'.repeat(32)}`],
  })).rejects.toThrow('trusted signer');
  await expect(loadSignedManifestPresentation({
    ...transport,
    trustedSigners: [],
  })).rejects.toThrow('trusted signer');
});
