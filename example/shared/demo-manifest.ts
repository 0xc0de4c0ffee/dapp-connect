import {
  encodeManifestEnvelope,
  encodeManifestRoot,
  manifestEnvelopeCid,
  manifestRootCid,
  parseManifestEnvelope,
  parseManifestRoot,
  type Link,
  type ManifestEnvelope,
  type ManifestRoot,
} from '@dapp-connect/sdk/manifest';
import { RAW_CODEC, cidBase32, createCid } from '@dapp-connect/sdk/ipld';

export const DEMO_MANIFEST_UPDATED_AT = 1_798_176_000;
export const DEMO_MANIFEST_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#0a0a0a"/><circle cx="16" cy="16" r="13" fill="none" stroke="#f4efe6" stroke-width="2.5"/><path d="M10.5 16h11" stroke="#f7931a" stroke-width="2.8" stroke-linecap="round"/><circle cx="10.5" cy="16" r="2.4" fill="#f7931a"/><circle cx="21.5" cy="16" r="2.4" fill="#f7931a"/><path d="M16 10.5v11" stroke="#f4efe6" stroke-width="1.8" stroke-dasharray="1.5 2.5" stroke-linecap="round"/></svg>';

export const DEMO_VAULT_ABI = JSON.stringify([
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
], null, 2);

export const DEMO_VAULT_CLEAR_SIGNING = JSON.stringify({
  context: { contract: { deployments: [] } },
  metadata: { owner: 'Dapp Connect Example' },
  display: {
    formats: {
      'balanceOf(address)': {
        intent: 'Read simulated vault balance',
        fields: [{ path: '#.account', label: 'Account', format: 'address' }],
      },
      'transfer(address,uint256)': {
        intent: 'Transfer simulated vault units',
        fields: [
          { path: '#.to', label: 'Recipient', format: 'address' },
          { path: '#.amount', label: 'Amount', format: 'tokenAmount' },
        ],
      },
    },
  },
}, null, 2);

export const DEMO_MANIFEST_AGENTS = `# Dapp Connect Example Vault

Informational application context for the Dapp Connect demo.
Manifest metadata is unverified display context and never authorizes wallet actions.
Signing and transaction requests are approved locally in the wallet.
`;

export interface DemoManifestOptions {
  chainId: number;
  address: string;
  methods: readonly string[];
  updatedAt?: number;
}

export interface DemoManifestBundle {
  envelope: ManifestEnvelope;
  root: ManifestRoot;
  envelopeBytes: Uint8Array;
  rootBytes: Uint8Array;
  envelopeCid: string;
  rootCid: string;
  leaves: ReadonlyArray<{
    cid: string;
    role: 'icon' | 'abi' | 'clearSigning' | 'agents';
    mediaType: string;
    bytes: Uint8Array;
  }>;
}

function rawLink(bytes: Uint8Array): Link {
  return { '/': cidBase32(createCid(bytes, RAW_CODEC)) };
}

const encoder = new TextEncoder();

/** Deterministic Dapp Manifest bundle matching the demo vault contract and methods. */
export function buildDemoManifest(options: DemoManifestOptions): DemoManifestBundle {
  const icon = encoder.encode(DEMO_MANIFEST_ICON_SVG);
  const abi = encoder.encode(DEMO_VAULT_ABI);
  const clearSigning = encoder.encode(DEMO_VAULT_CLEAR_SIGNING);
  const agents = encoder.encode(DEMO_MANIFEST_AGENTS);
  const iconLink = rawLink(icon);
  const abiLink = rawLink(abi);
  const clearSigningLink = rawLink(clearSigning);
  const agentsLink = rawLink(agents);
  const blocks: Record<string, { size: number; mediaType: string; name?: string; description?: string }> = {
    [iconLink['/']]: {
      size: icon.length,
      mediaType: 'image/svg+xml',
      description: 'Dapp Connect example icon',
    },
    [abiLink['/']]: {
      size: abi.length,
      mediaType: 'application/json',
      name: 'vault-abi.json',
      description: 'Simulated vault ABI',
    },
    [clearSigningLink['/']]: {
      size: clearSigning.length,
      mediaType: 'application/json',
      name: 'vault-clear-signing.json',
      description: 'Simulated vault clear-signing descriptor',
    },
    [agentsLink['/']]: {
      size: agents.length,
      mediaType: 'text/markdown',
      name: 'llms.txt',
      description: 'Informational application context',
    },
  };
  const methods = [...new Set(options.methods)].sort();
  const rootInput: ManifestRoot = {
    version: 1,
    id: 'dapp-connect-example-vault',
    name: 'Dapp Connect Example Vault',
    description: 'Simulated vault context for pairwise Dapp Connect sessions over Nostr relays.',
    updatedAt: options.updatedAt ?? DEMO_MANIFEST_UPDATED_AT,
    maintainers: ['Dapp Connect example'],
    methods,
    icon: iconLink,
    agents: agentsLink,
    contracts: [{
      chainId: options.chainId,
      address: options.address as `0x${string}`,
      name: 'Example Vault',
      standards: [20],
      abi: abiLink,
      clearSigning: clearSigningLink,
    }],
    blocks,
  };
  const root = parseManifestRoot(rootInput);
  const rootBytes = encodeManifestRoot(root);
  const rootCid = manifestRootCid(root);
  const envelopeInput: ManifestEnvelope = { version: 1, root: { '/': rootCid } };
  const envelope = parseManifestEnvelope(envelopeInput);
  const envelopeBytes = encodeManifestEnvelope(envelope);
  return {
    envelope,
    root,
    envelopeBytes,
    rootBytes,
    envelopeCid: manifestEnvelopeCid(envelope),
    rootCid,
    leaves: [
      { cid: iconLink['/'], role: 'icon', mediaType: 'image/svg+xml', bytes: icon },
      { cid: abiLink['/'], role: 'abi', mediaType: 'application/json', bytes: abi },
      { cid: clearSigningLink['/'], role: 'clearSigning', mediaType: 'application/json', bytes: clearSigning },
      { cid: agentsLink['/'], role: 'agents', mediaType: 'text/markdown', bytes: agents },
    ],
  };
}

/** Relative manifest path for dev root, built localhost, or GitHub Pages project paths. */
export function demoManifestRelativePath(href: string): string {
  const url = new URL('manifest/envelope.cbor', href);
  return `./${url.pathname.replace(/^\/+/, '')}`;
}

export function demoManifestStaticBase(href: string): string {
  return new URL('manifest/', href).href;
}
