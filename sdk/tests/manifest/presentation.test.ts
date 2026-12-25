import { expect, test } from 'bun:test';
import { cidBase32, createCid } from '@dapp-connect/sdk/ipld';
import {
  MANIFEST_AGENTS_WARNING,
  MANIFEST_PRESENTATION_WARNING,
  buildManifestPresentation,
  type ManifestRoot,
} from '@dapp-connect/sdk/manifest';

const abiBytes = new TextEncoder().encode('{"abi":[]}');
const clearBytes = new TextEncoder().encode('{"context":{}}');
const iconBytes = new Uint8Array([1, 2, 3]);
const agentsBytes = new TextEncoder().encode('# App\n');

const abiCid = cidBase32(createCid(abiBytes));
const clearCid = cidBase32(createCid(clearBytes));
const iconCid = cidBase32(createCid(iconBytes));
const agentsCid = cidBase32(createCid(agentsBytes));

const root: ManifestRoot = {
  version: 1,
  name: 'Example App',
  description: 'Example manifest.',
  methods: ['eth_call'],
  icon: { '/': iconCid },
  agents: { '/': agentsCid },
  contracts: [
    {
      chainId: 1,
      address: '0x1111111111111111111111111111111111111111',
      name: 'Token',
      standards: [20],
      abi: { '/': abiCid },
      clearSigning: { '/': clearCid },
    },
  ],
  blocks: {
    [abiCid]: { size: abiBytes.length, mediaType: 'application/json', description: 'ABI' },
    [clearCid]: { size: clearBytes.length, mediaType: 'application/json' },
    [iconCid]: { size: iconBytes.length, mediaType: 'image/png' },
    [agentsCid]: { size: agentsBytes.length, mediaType: 'text/markdown' },
  },
  updatedAt: 1_793_600_000,
};

test('presentation stays unverified and marks loaded blocks without fetching', () => {
  const view = buildManifestPresentation(root, { loadedBlocks: [abiCid, iconCid] });

  expect(view.metadata).toBe('unverified');
  expect(view.authorization).toBe('never');
  expect(view.warning).toBe(MANIFEST_PRESENTATION_WARNING);
  expect(view.warning).toContain('binding');
  expect(view.name).toBe('Example App');
  expect(view.description).toBe('Example manifest.');
  expect(view.methods).toEqual(['eth_call']);

  expect(view.icon?.cid).toBe(iconCid);
  expect(view.icon?.block?.state).toBe('loaded');
  expect(view.icon?.block?.available).toBe(true);

  expect(view.agents?.cid).toBe(agentsCid);
  expect(view.agents?.informational).toBe(true);
  expect(view.agents?.warning).toBe(MANIFEST_AGENTS_WARNING);
  expect(view.agents?.block?.loaded).toBe(false);
  expect(view.agents?.block?.state).toBe('declared');

  expect(view.blocks).toHaveLength(4);
  const byCid = new Map(view.blocks.map((block) => [block.cid, block]));
  expect(byCid.get(abiCid)?.loaded).toBe(true);
  expect(byCid.get(clearCid)?.available).toBe(false);
  expect(byCid.get(clearCid)?.state).toBe('declared');
  expect(byCid.get(clearCid)?.description).toBeUndefined();
});

test('each contract exposes ABI and clear-signing CIDs but clear signing stays unverified', () => {
  const view = buildManifestPresentation(root, { loadedBlocks: [clearCid] });
  const contract = view.contracts[0]!;

  expect(contract.chainId).toBe(1);
  expect(contract.address).toBe('0x1111111111111111111111111111111111111111');
  expect(contract.name).toBe('Token');
  expect(contract.standards).toEqual([20]);
  expect(contract.abiCid).toBe(abiCid);
  expect(contract.abi?.loaded).toBe(false);
  expect(contract.clearSigningCid).toBe(clearCid);
  expect(contract.clearSigning).toBe('unverified');
  expect(contract.clearSigningBlock?.loaded).toBe(true);
  expect(contract.rawCalldataWarning).toBe(false);
});

test('a contract without clear signing warns and remains unverified', () => {
  const view = buildManifestPresentation({
    version: 1,
    name: 'No Clear Signing',
    updatedAt: 0,
    contracts: [{
      chainId: 1,
      address: '0x2222222222222222222222222222222222222222',
      abi: { '/': abiCid },
    }],
    blocks: {
      [abiCid]: { size: abiBytes.length, mediaType: 'application/json' },
    },
  });
  const contract = view.contracts[0]!;

  expect(contract.clearSigning).toBe('unverified');
  expect(contract.standards).toEqual([]);
  expect(contract.clearSigningCid).toBeUndefined();
  expect(contract.clearSigningBlock).toBeUndefined();
  expect(contract.rawCalldataWarning).toBe(true);
});

test('a root without declared blocks yields an empty display state', () => {
  const view = buildManifestPresentation({ version: 1, name: 'Bare', updatedAt: 0 });

  expect(view.blocks).toEqual([]);
  expect(view.contracts).toEqual([]);
  expect(view.icon).toBeUndefined();
  expect(view.agents).toBeUndefined();
  expect(view.methods).toEqual([]);
  expect(view.metadata).toBe('unverified');
});
