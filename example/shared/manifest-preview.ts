import {
  createGatewayCidResolver,
  loadManifestPresentation,
  type ManifestPresentation,
} from '@dapp-connect/sdk/manifest';

export interface DemoManifestPreviewInput {
  manifest: string;
  authority: string;
  origin?: string;
  gateway?: string;
}

/** Fetch and present one explicit manifest reference; never grants authority. */
export async function previewDemoManifest(
  input: DemoManifestPreviewInput,
): Promise<ManifestPresentation> {
  if (input.manifest.startsWith('b') && input.gateway === undefined) {
    throw new Error('set VITE_MANIFEST_GATEWAY to preview a CID manifest');
  }
  const cidResolver = input.gateway === undefined
    ? undefined
    : createGatewayCidResolver({ gateway: input.gateway });
  const result = await loadManifestPresentation({
    manifest: input.manifest,
    authority: input.authority,
    ...(input.origin === undefined ? {} : { connectorOrigin: input.origin }),
    ...(cidResolver === undefined ? {} : { cidResolver }),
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
