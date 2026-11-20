import type { BlockInfo, ManifestRoot } from './model.ts';

/**
 * Presentation never promotes metadata to trusted state. Only an established
 * application binding (TLS origin, ENS name, or trusted signer) can do that
 * elsewhere, and a manifest still never authorizes wallet operations.
 */
export const MANIFEST_PRESENTATION_WARNING =
  'Manifest metadata is unverified. Establish an origin, ENS, or signer binding ' +
  'before trusting the name, links, contracts, ABIs, or clear-signing data. ' +
  'A manifest never authorizes wallet operations.';

export const MANIFEST_LLM_WARNING =
  'LLM content is informational only. It must never influence signing, approval, ' +
  'authorization, ABI interpretation, or clear-signing interpretation.';

export type ManifestDisplayState = 'unverified';
export type ManifestBlockState = 'declared' | 'loaded';

export interface ManifestBlockPresentation {
  cid: string;
  mediaType: string;
  size: number;
  description?: string;
  /** `loaded` only when the caller supplied verified bytes; this builder never fetches. */
  state: ManifestBlockState;
  loaded: boolean;
  /** True when the block can be displayed now (`state === 'loaded'`). */
  available: boolean;
}

export interface ManifestIconPresentation {
  cid: string;
  block?: ManifestBlockPresentation;
}

export interface ManifestLlmPresentation {
  cid: string;
  /** Always informational; never a signing input. */
  informational: true;
  warning: string;
  block?: ManifestBlockPresentation;
}

export interface ManifestContractPresentation {
  chainId: number;
  address: string;
  name?: string;
  /** Unverified publisher claims; never interpreted as interface support. */
  standards: readonly string[];
  abiCid: string;
  clearSigningCid?: string;
  /** Clear signing is never claimed from manifest metadata alone. */
  clearSigning: 'unverified';
  abi?: ManifestBlockPresentation;
  clearSigningBlock?: ManifestBlockPresentation;
  /** True when no clearSigning link is declared; show raw calldata with a warning. */
  rawCalldataWarning: boolean;
}

export interface ManifestPresentationLinks {
  website?: string;
  docs?: string;
  support?: string;
  privacy?: string;
  terms?: string;
}

export interface ManifestPresentation {
  /** Metadata state is always unverified; this builder performs no authorization. */
  metadata: ManifestDisplayState;
  /** A manifest can never supply authorization. */
  authorization: 'never';
  warning: string;
  name: string;
  origin?: string;
  description?: string;
  icon?: ManifestIconPresentation;
  llm?: ManifestLlmPresentation;
  links: ManifestPresentationLinks;
  /** Informational method hints only; live RPC remains authoritative. */
  methods: readonly string[];
  contracts: ManifestContractPresentation[];
  blocks: ManifestBlockPresentation[];
  updatedAt: number;
}

export interface ManifestPresentationOptions {
  /**
   * CIDs whose verified bytes are already available to the caller. Presentation
   * does not fetch or decode them, and never infers trust from availability.
   */
  loadedBlocks?: Iterable<string>;
}

function blockPresentation(
  cid: string,
  info: BlockInfo,
  loaded: ReadonlySet<string>,
): ManifestBlockPresentation {
  const isLoaded = loaded.has(cid);
  return {
    cid,
    mediaType: info.mediaType,
    size: info.size,
    ...(info.description === undefined ? {} : { description: info.description }),
    state: isLoaded ? 'loaded' : 'declared',
    loaded: isLoaded,
    available: isLoaded,
  };
}

/**
 * Pure display-state builder for an already validated root. It performs no
 * fetching, decoding, signature checks, or authorization decisions.
 */
export function buildManifestPresentation(
  root: ManifestRoot,
  options: ManifestPresentationOptions = {},
): ManifestPresentation {
  const loaded = new Set(options.loadedBlocks ?? []);
  const declared = root.blocks ?? {};
  const present = (cid: string): ManifestBlockPresentation | undefined => {
    const info = declared[cid];
    return info === undefined ? undefined : blockPresentation(cid, info, loaded);
  };

  const blocks = Object.keys(declared)
    .sort()
    .map((cid) => blockPresentation(cid, declared[cid]!, loaded));

  const iconCid = root.icon?.['/'];
  const iconBlock = iconCid === undefined ? undefined : present(iconCid);
  const icon: ManifestIconPresentation | undefined = iconCid === undefined
    ? undefined
    : { cid: iconCid, ...(iconBlock === undefined ? {} : { block: iconBlock }) };

  const llmCid = root.llm?.['/'];
  const llmBlock = llmCid === undefined ? undefined : present(llmCid);
  const llm: ManifestLlmPresentation | undefined = llmCid === undefined
    ? undefined
    : {
        cid: llmCid,
        informational: true,
        warning: MANIFEST_LLM_WARNING,
        ...(llmBlock === undefined ? {} : { block: llmBlock }),
      };

  const contracts = (root.contracts ?? []).map((contract): ManifestContractPresentation => {
    const abiCid = contract.abi['/'];
    const clearSigningCid = contract.clearSigning?.['/'];
    const abi = present(abiCid);
    const clearSigningBlock = clearSigningCid === undefined ? undefined : present(clearSigningCid);
    return {
      chainId: contract.chainId,
      address: contract.address,
      ...(contract.name === undefined ? {} : { name: contract.name }),
      standards: [...(contract.standards ?? [])],
      abiCid,
      ...(clearSigningCid === undefined ? {} : { clearSigningCid }),
      clearSigning: 'unverified',
      ...(abi === undefined ? {} : { abi }),
      ...(clearSigningBlock === undefined ? {} : { clearSigningBlock }),
      rawCalldataWarning: clearSigningCid === undefined,
    };
  });

  const links: ManifestPresentationLinks = {};
  for (const key of ['website', 'docs', 'support', 'privacy', 'terms'] as const) {
    const value = root.links?.[key];
    if (value !== undefined) links[key] = value;
  }

  return {
    metadata: 'unverified',
    authorization: 'never',
    warning: MANIFEST_PRESENTATION_WARNING,
    name: root.name,
    ...(root.origin === undefined ? {} : { origin: root.origin }),
    ...(root.description === undefined ? {} : { description: root.description }),
    ...(icon === undefined ? {} : { icon }),
    ...(llm === undefined ? {} : { llm }),
    links,
    methods: [...(root.methods ?? [])],
    contracts,
    blocks,
    updatedAt: root.updatedAt,
  };
}
