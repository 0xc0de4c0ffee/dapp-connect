import { normalizeOrigin } from 'dapp-connect/ercx';
import { discoverManifest, type ManifestDiscoveryInput, type ManifestLocation } from './discovery.ts';
import { fetchManifest, type FetchedManifest, type ManifestFetchOptions } from './fetch.ts';
import { buildManifestPresentation, type ManifestPresentation } from './presentation.ts';
import {
  verifyManifestSignatures,
  type VerifiedManifestSignature,
  type VerifyManifestSignatureOptions,
} from './signature.ts';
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

export interface SignedManifestPreview extends ManifestPreview {
  /** Cryptographically valid claims only until host trust options are applied. */
  rootCid: string;
  signatures: VerifiedManifestSignature[];
}

export interface ManifestTrustOptions {
  /** Require an HTTPS/loopback origin binding matching this normalized origin. */
  trustedOrigin?: string;
  /** Require at least one verified signature from this exact signer allowlist. */
  trustedSigners?: readonly string[];
}

/** Apply host-supplied trust constraints to a verified signed preview. */
export function assertManifestTrust(
  preview: Pick<SignedManifestPreview, 'location' | 'signatures'>,
  trust: ManifestTrustOptions,
): void {
  if (trust.trustedOrigin !== undefined) {
    const expected = normalizeOrigin(trust.trustedOrigin);
    if (preview.location.binding.kind !== 'origin' ||
        preview.location.binding.origin !== expected) {
      throw new Error('Manifest origin does not match trusted origin');
    }
  }
  if (trust.trustedSigners !== undefined) {
    const allowed = new Set(trust.trustedSigners.map((signer) => signer.toLowerCase()));
    if (allowed.size === 0 ||
        !preview.signatures.some((entry) => allowed.has(entry.signature.signer.toLowerCase()))) {
      throw new Error('Manifest has no trusted signer');
    }
  }
}

async function fetchPreview(options: ManifestPreviewOptions): Promise<{
  location: ManifestLocation;
  fetched: FetchedManifest;
  presentation: ManifestPresentation;
}> {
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
    fetched,
    presentation: buildManifestPresentation(fetched.root, {
      ...(loadedBlocks === undefined ? {} : { loadedBlocks }),
    }),
  };
}

/**
 * Discovery, bounded retrieval, and pure presentation in one call. The result
 * remains unverified application context; it never authorizes wallet actions.
 */
export async function loadManifestPresentation(
  options: ManifestPreviewOptions,
): Promise<ManifestPreview> {
  const { location, fetched, presentation } = await fetchPreview(options);
  return { location, root: fetched.root, presentation };
}

/**
 * Signed preview: every envelope signature must verify against the CID-linked
 * root. The result is cryptographically valid publisher claims only — no
 * origin, host-identity, permission, or authorization binding is claimed.
 */
export async function loadSignedManifestPresentation(
  options: ManifestPreviewOptions & VerifyManifestSignatureOptions & ManifestTrustOptions,
): Promise<SignedManifestPreview> {
  const { erc1271, trustedOrigin, trustedSigners, ...previewOptions } = options;
  const { location, fetched, presentation } = await fetchPreview(previewOptions);
  const rootCid = fetched.envelope.root['/'];
  const signatures = await verifyManifestSignatures(fetched.envelope, rootCid,
    erc1271 === undefined ? {} : { erc1271 });
  if (signatures.length === 0) throw new Error('Manifest has no signatures');
  const preview = { location, root: fetched.root, presentation, rootCid, signatures };
  assertManifestTrust(preview, {
    ...(trustedOrigin === undefined ? {} : { trustedOrigin }),
    ...(trustedSigners === undefined ? {} : { trustedSigners }),
  });
  return preview;
}
