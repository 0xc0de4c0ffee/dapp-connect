import { discoverManifest, type ManifestDiscoveryInput, type ManifestLocation } from './discovery.ts';
import { fetchManifest, type ManifestFetchOptions } from './fetch.ts';
import { buildManifestPresentation, type ManifestPresentation } from './presentation.ts';
import type { ManifestRoot } from './model.ts';

export interface ManifestPreviewOptions extends ManifestDiscoveryInput, ManifestFetchOptions {
  /** CIDs whose verified bytes are already available; presentation never fetches them. */
  loadedBlocks?: Iterable<string>;
}

export interface ManifestPreview {
  location: ManifestLocation;
  root: ManifestRoot;
  presentation: ManifestPresentation;
}

/**
 * Discovery, bounded retrieval, and pure presentation in one call. The result
 * remains unverified application context; it never authorizes wallet actions.
 */
export async function loadManifestPresentation(
  options: ManifestPreviewOptions,
): Promise<ManifestPreview> {
  const {
    loadedBlocks, fetch, cidResolver, timeoutMs, maxEnvelopeBytes, maxRootBytes,
    ...discovery
  } = options;
  const location = await discoverManifest(discovery);
  const fetched = await fetchManifest(location, {
    ...(fetch === undefined ? {} : { fetch }),
    ...(cidResolver === undefined ? {} : { cidResolver }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxEnvelopeBytes === undefined ? {} : { maxEnvelopeBytes }),
    ...(maxRootBytes === undefined ? {} : { maxRootBytes }),
  });
  return {
    location,
    root: fetched.root,
    presentation: buildManifestPresentation(fetched.root, {
      ...(loadedBlocks === undefined ? {} : { loadedBlocks }),
    }),
  };
}
