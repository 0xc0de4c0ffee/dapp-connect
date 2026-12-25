/**
 * Decentralized Application Manifest for ERC-X: deterministic DAG-CBOR codec, bounded model,
 * ordered discovery, bounded retrieval, and signature verification.
 *
 * Envelope and root bytes are verified separately. No inline JSON wrapper is accepted.
 */
export * from './value.ts';
export { normalizeManifest } from 'dapp-connect/ercx';
export * from './cbor.ts';
export * from './decode.ts';
export * from './model.ts';
export * from './parse.ts';
export * from './discovery.ts';
export * from './fetch.ts';
export * from './signature.ts';
export * from './blocks.ts';
export * from './resolvers.ts';
export * from './presentation.ts';
export * from './preview.ts';
