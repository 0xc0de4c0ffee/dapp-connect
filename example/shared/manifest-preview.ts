import {
  createGatewayCidResolver,
  loadManifestPresentation,
  verifyCidBytes,
  type ManifestBlock,
  type ManifestCidResolver,
  type ManifestPresentation,
} from '@dapp-connect/sdk/manifest';
import { DAG_CBOR_CODEC } from '@dapp-connect/sdk/ipld';

export const MAX_MANIFEST_ENVELOPE_BYTES = 64 * 1024;

export interface DemoManifestPreviewInput {
  manifest: string;
  origin?: string;
  gateway?: string;
  gateways?: readonly string[];
  /** Same-content HTTP envelope used only if the primary manifest is a CID. */
  fallbackManifest?: string;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Manifest fallback response is too large');
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) {
      throw new Error('Manifest fallback response is too large');
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Manifest fallback response is too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new Error('Manifest fallback response is too large');
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function fallbackEnvelope(
  cid: string,
  origin: string | undefined,
  fallback: string,
): Promise<Uint8Array> {
  if (origin === undefined) throw new Error('Manifest origin is required');
  const url = new URL(fallback, `${origin}/`).href;
  const response = await fetch(url, { redirect: 'manual' });
  if (!response.ok || response.status !== 200) {
    throw new Error(`Manifest fallback response status is ${response.status}`);
  }
  const bytes = await readBoundedBytes(response, MAX_MANIFEST_ENVELOPE_BYTES);
  verifyCidBytes(cid, bytes, DAG_CBOR_CODEC);
  return bytes;
}

/** Race multiple gateway resolvers; each candidate verifies the requested CID bytes. */
export function createMultiGatewayCidResolver(
  gateways: readonly string[],
  options: {
    fallbackCid?: string;
    fallbackOrigin?: string;
    fallbackManifest?: string;
    staticBlocksBase?: string;
  } = {},
): ManifestCidResolver {
  const resolvers = gateways.map((gateway) => createGatewayCidResolver({ gateway }));
  if (options.staticBlocksBase) {
    resolvers.unshift(createGatewayCidResolver({ gateway: options.staticBlocksBase }));
  }
  return async (cid, path) => {
    if (path !== undefined) throw new Error('Manifest gateway cannot verify a path under a content root');
    const attempts: Array<Promise<Uint8Array | ManifestBlock>> = resolvers.map((resolver) => resolver(cid));
    if (options.fallbackManifest && options.fallbackOrigin && cid === options.fallbackCid) {
      attempts.unshift(fallbackEnvelope(cid, options.fallbackOrigin, options.fallbackManifest));
    }
    if (attempts.length === 0) throw new Error('Manifest gateway is not configured');
    try {
      return await Promise.any(attempts);
    } catch (error) {
      const errors = error instanceof AggregateError ? error.errors : [error];
      throw new AggregateError(errors, 'all manifest gateways failed');
    }
  };
}

function previewGateways(input: DemoManifestPreviewInput): string[] {
  const list: string[] = [];
  if (input.gateway) list.push(input.gateway);
  for (const gateway of input.gateways ?? []) {
    if (!list.includes(gateway)) list.push(gateway);
  }
  return list;
}

/** Fetch and present one explicit manifest reference; never grants authority. */
export async function previewDemoManifest(
  input: DemoManifestPreviewInput,
): Promise<ManifestPresentation> {
  const isCid = !input.manifest.startsWith('./');
  const gateways = previewGateways(input);
  if (isCid && gateways.length === 0 && !(input.fallbackManifest && input.origin)) {
    throw new Error('set VITE_MANIFEST_GATEWAY or VITE_MANIFEST_GATEWAYS to preview a CID manifest');
  }
  let staticBlocksBase: string | undefined;
  const staticPath = input.manifest.startsWith('./') ? input.manifest : input.fallbackManifest;
  if (staticPath?.startsWith('./') && input.origin) {
    const envelopeUrl = new URL(staticPath, `${input.origin}/`).href;
    staticBlocksBase = new URL('./blocks/', envelopeUrl).href;
  }
  const cidResolver = createMultiGatewayCidResolver(gateways, {
    ...(isCid ? { fallbackCid: input.manifest } : {}),
    ...(input.origin === undefined ? {} : { fallbackOrigin: input.origin }),
    ...(input.fallbackManifest === undefined ? {} : { fallbackManifest: input.fallbackManifest }),
    ...(staticBlocksBase === undefined ? {} : { staticBlocksBase }),
  });
  const result = await loadManifestPresentation({
    manifest: input.manifest,
    ...(input.origin === undefined ? {} : { connectorOrigin: input.origin }),
    cidResolver,
  });
  return result.presentation;
}

export function manifestPreviewSummary(presentation: ManifestPresentation): string {
  return [
    `Manifest: ${presentation.name} (${presentation.metadata})`,
    `${presentation.contracts.length} contract(s), ${presentation.blocks.length} block(s)`,
    'display context only; not authorization',
  ].join(' · ');
}

/**
 * One controller owns preview generation: only the latest refresh can write to
 * the element, and a cleared input hides it. The preview stays unverified
 * display context and never grants authority.
 */
export function createManifestPreviewController(
  element: HTMLElement,
  load: (input: DemoManifestPreviewInput) => Promise<ManifestPresentation> = previewDemoManifest,
): { refresh(input?: DemoManifestPreviewInput): Promise<void> } {
  let generation = 0;
  return {
    async refresh(input) {
      const current = ++generation;
      if (input === undefined) {
        element.hidden = true;
        element.textContent = '';
        return;
      }
      element.hidden = false;
      element.textContent = 'Manifest preview: loading…';
      try {
        const presentation = await load(input);
        if (current === generation) element.textContent = manifestPreviewSummary(presentation);
      } catch (error) {
        if (current === generation) {
          element.textContent = `Manifest preview unavailable: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    },
  };
}
