/** NIP-11 relay information parsing and fetching. Core-internal, not shared protocol state. */

import type { Limitations, RelayInformation } from 'nostr-tools/nip11';

/** Fields consumed from a NIP-11 `limitation` object. */
export interface RelayInfo {
  max_message_length?: number;
  max_content_length?: number;
  max_event_tags?: number;
  auth_required?: boolean;
  payment_required?: boolean;
  restricted_writes?: boolean;
  created_at_lower_limit?: number;
  supported_nips?: number[];
}

export function relayInfoUrl(relay: string): string {
  const url = new URL(relay);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  else if (url.protocol === 'ws:') url.protocol = 'http:';
  else throw new Error('relay info URL is invalid');
  return url.toString();
}

function positiveInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) > 0 ? value as number : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

export function parseRelayInfo(value: unknown): RelayInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('relay info is invalid');
  }
  const input = value as Partial<RelayInformation> & Record<string, unknown>;
  const rawLimits = input.limitation;
  if (rawLimits !== undefined &&
      (!rawLimits || typeof rawLimits !== 'object' || Array.isArray(rawLimits))) {
    throw new Error('relay info limitation is invalid');
  }
  const limits = (rawLimits ?? {}) as Partial<Limitations>;
  const nips = (() => {
    if (input.supported_nips === undefined) return undefined;
    if (!Array.isArray(input.supported_nips) || input.supported_nips.length > 1_024 ||
        input.supported_nips.some((item) => !Number.isSafeInteger(item) || item < 0)) {
      throw new Error('relay info supported_nips is invalid');
    }
    return [...new Set(input.supported_nips as number[])].sort((left, right) => left - right);
  })();
  const maxMessage = positiveInteger(limits.max_message_length);
  const maxContent = positiveInteger(limits.max_content_length);
  const maxTags = positiveInteger(limits.max_event_tags);
  const lowerLimit = nonNegativeInteger(limits.created_at_lower_limit);
  return {
    ...(maxMessage === undefined ? {} : { max_message_length: maxMessage }),
    ...(maxContent === undefined ? {} : { max_content_length: maxContent }),
    ...(maxTags === undefined ? {} : { max_event_tags: maxTags }),
    ...(lowerLimit === undefined ? {} : { created_at_lower_limit: lowerLimit }),
    ...(nips === undefined ? {} : { supported_nips: nips }),
    ...(limits.auth_required === true ? { auth_required: true } : {}),
    ...(limits.payment_required === true ? { payment_required: true } : {}),
    ...(limits.restricted_writes === true ? { restricted_writes: true } : {}),
  };
}

export async function fetchRelayInfo(
  relay: string,
  options: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<RelayInfo> {
  const request = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxBytes = options.maxBytes ?? 262_144;
  if (!request || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('relay info request is unavailable');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await request(relayInfoUrl(relay), {
      signal: controller.signal,
      headers: { Accept: 'application/nostr+json' },
    });
    if (!response.ok) throw new Error('relay info request failed');
    return parseRelayInfo(await readBoundedJson(response, maxBytes, controller));
  } finally {
    clearTimeout(timer);
  }
}

/** Read and parse a JSON body without trusting its declared or actual length. */
async function readBoundedJson(
  response: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<unknown> {
  if (!response.body) throw new Error('relay info response is empty');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        controller.abort();
        throw new Error('relay info response is too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('relay info response is invalid');
  }
}
