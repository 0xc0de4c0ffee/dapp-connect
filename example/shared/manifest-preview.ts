import {
  createGatewayCidResolver,
  loadManifestPresentation,
  type ManifestPresentation,
} from '@dapp-connect/sdk/manifest';

export interface DemoManifestPreviewInput {
  manifest: string;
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
