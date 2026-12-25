import { utf8Size } from '../common/util.ts';
import type { Envelope, Retention } from '../wire/types.ts';
import { normalizeOrigin, normalizeRelays } from '../wire/uri.ts';
import type { SessionConnectParams, SessionConnectResult } from './types.ts';
import { DropRequest } from '../errors.ts';
import type { SessionProfile } from '../profiles.ts';
import { asMethods } from '../wire/validation.ts';
import { sameRelays } from './utils.ts';

const CONNECT_PARAMS = new Set([
  'version', 'role', 'secret', 'envelope', 'retention', 'relays', 'origin', 'methods',
]);
const CONNECT_RESULT = new Set([
  'version', 'role', 'envelope', 'retention', 'relays', 'methods',
]);

/** Received method lists must arrive canonically sorted; never sort for the peer. */
export function canonicalMethods(value: unknown): string[] {
  const sorted = asMethods(value);
  if (sorted.some((method, index) => method !== (value as unknown[])[index])) {
    throw new Error('methods are invalid');
  }
  return sorted;
}

function requireChunkMethods(methods: readonly string[]): void {
  if (!methods.includes('session_chunk') || !methods.includes('session_chunk_ready')) {
    throw new Error('chunk controls are required');
  }
}


export interface ConnectExpectation {
  secret: string;
  envelope: Envelope;
  retention: Retention;
  profile: SessionProfile;
  expiry?: number;
}

/**
 * Stateless Connect validation: a fully valid request is required before the
 * caller may claim the one-time secret. Malformed, wrong-secret, expired, or
 * mismatched requests are dropped without any oracle or state change.
 */
export function parseConnectParams(value: unknown, expected: ConnectExpectation): {
  role: string;
  relays: string[];
  origin?: string;
} {
  const params = value as Partial<SessionConnectParams> | undefined;
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.keys(params).some((key) => !CONNECT_PARAMS.has(key)) ||
      params.version !== '1' || params.envelope !== expected.envelope ||
      params.retention !== expected.retention || params.secret !== expected.secret ||
      typeof params.role !== 'string' || !params.role ||
      utf8Size(params.role) > 128 || !Array.isArray(params.relays)) {
    throw new DropRequest('connect request is invalid');
  }
  try { requireChunkMethods(canonicalMethods(params.methods)); } catch {
    throw new DropRequest('connect request is invalid');
  }
  if (expected.expiry !== undefined && expected.expiry <= Math.floor(Date.now() / 1000)) {
    throw new DropRequest('invite has expired');
  }
  let origin: string | undefined;
  try { origin = params.origin === undefined ? undefined : normalizeOrigin(params.origin); }
  catch { throw new DropRequest('connect request is invalid'); }
  let relays: string[];
  try { relays = normalizeRelays(params.relays); }
  catch { throw new DropRequest('connect request is invalid'); }
  return { role: params.role, relays, ...(origin === undefined ? {} : { origin }) };
}

export function parseAcceptResult(value: unknown, expected: {
  profile: ConnectExpectation['profile']; role: string;
  envelope: Envelope; retention: Retention; relays: readonly string[];
}): { relays: string[]; methods?: string[] } {
  const result = value as SessionConnectResult | undefined;
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.keys(result).some((key) => !CONNECT_RESULT.has(key)) ||
      result.version !== '1' || result.envelope !== expected.envelope ||
      result.retention !== expected.retention || result.role !== expected.role) {
    throw new Error('connect result is invalid');
  }
  const methods = canonicalMethods(result.methods);
  requireChunkMethods(methods);
  const relays = normalizeRelays(result.relays);
  if (relays.some((relay) => !expected.relays.includes(relay))) {
    throw new Error('connect relays are outside the invitation intersection');
  }
  return { relays, methods };
}

export function assertCapabilityEcho(value: unknown, methods: readonly string[]): void {
  const confirmed = value as { methods?: unknown } | undefined;
  if (!confirmed || typeof confirmed !== 'object' || Array.isArray(confirmed) ||
      Object.keys(confirmed).some((key) => key !== 'methods') ||
      !sameRelays(canonicalMethods(confirmed.methods), [...methods])) {
    throw new Error('connect confirmation failed');
  }
}
