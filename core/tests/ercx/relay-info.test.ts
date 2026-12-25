import { expect, test } from 'bun:test';
import {
  DEFAULT_LIMITS,
  relayInfoUrl,
  fetchRelayInfo,
  mergeRelayLimits,
  parseRelayInfo,
} from 'dapp-connect/ercx';

test('NIP-11 relay URL and limitation fields are normalized', () => {
  expect(relayInfoUrl('wss://relay.example/')).toBe('https://relay.example/');
  expect(relayInfoUrl('ws://localhost:4444/relay')).toBe('http://localhost:4444/relay');
  expect(parseRelayInfo({
    supported_nips: [1, 40, 59, 40],
    limitation: {
      max_message_length: 4096,
      max_content_length: 2048,
      max_event_tags: 8,
      created_at_lower_limit: 86_400,
      auth_required: true,
      payment_required: false,
      ignored: true,
    },
    ignored: true,
  })).toEqual({
    max_message_length: 4096,
    max_content_length: 2048,
    max_event_tags: 8,
    created_at_lower_limit: 86_400,
    supported_nips: [1, 40, 59],
    auth_required: true,
  });
  expect(mergeRelayLimits([
    { max_message_length: 8_000, max_content_length: 4_000 },
    { max_message_length: 6_000, max_event_tags: 16, created_at_lower_limit: 996_400 },
  ], DEFAULT_LIMITS, 1_000_000)).toEqual({
    ...DEFAULT_LIMITS,
    maxMessageBytes: 6_000,
    maxContentChars: 4_000,
    maxEventTags: 16,
    maxPastSeconds: 3_600,
  });
});

test('NIP-11 fetch reads the standard limitation object and validates bounds', async () => {
  const info = await fetchRelayInfo('wss://relay.example', {
    fetch: (() => Promise.resolve(new Response(JSON.stringify({
      supported_nips: [1, 40, 59],
      limitation: {
        max_message_length: 1024,
        max_content_length: 512,
        restricted_writes: true,
      },
    }), { status: 200 }))) as unknown as typeof fetch,
  });
  expect(info).toEqual({
    max_message_length: 1024,
    max_content_length: 512,
    restricted_writes: true,
    supported_nips: [1, 40, 59],
  });
  await expect(fetchRelayInfo('wss://relay.example', {
    fetch: (() => Promise.resolve(new Response('no', { status: 500 }))) as unknown as typeof fetch,
  })).rejects.toThrow('relay info');
  expect(() => parseRelayInfo([])).toThrow('relay info');
  expect(() => parseRelayInfo({ limitation: 'invalid' })).toThrow('limitation');
  expect(() => parseRelayInfo({ supported_nips: ['40'] })).toThrow('supported_nips');
  expect(parseRelayInfo({ limitation: { created_at_lower_limit: 0 } }))
    .toEqual({ created_at_lower_limit: 0 });
  expect(mergeRelayLimits([{ created_at_lower_limit: 0 }], DEFAULT_LIMITS, 1_000_000)
    .maxPastSeconds).toBe(DEFAULT_LIMITS.maxPastSeconds);
  expect(mergeRelayLimits([{ created_at_lower_limit: 999_940 }],
    DEFAULT_LIMITS, 1_000_000).maxPastSeconds).toBe(60);
  // NIP-11 implementations use both an absolute timestamp and a relative
  // past offset under the same field; apply whichever is stricter.
  expect(mergeRelayLimits([{ created_at_lower_limit: 3_600 }],
    DEFAULT_LIMITS, 1_000_000_000).maxPastSeconds).toBe(3_600);
  expect(mergeRelayLimits([{ created_at_lower_limit: 3_600 }],
    DEFAULT_LIMITS, 1_750_000_000).maxPastSeconds).toBe(3_600);
});

test('NIP-11 fetch rejects oversized response bodies before parsing', async () => {
  const body = JSON.stringify({
    limitation: { max_message_length: 65_536 },
    padding: 'x'.repeat(4_096),
  });
  await expect(fetchRelayInfo('wss://relay.example', {
    maxBytes: 1_024,
    fetch: (() => Promise.resolve(new Response(body))) as unknown as typeof fetch,
  })).rejects.toThrow('too large');
  const ok = await fetchRelayInfo('wss://relay.example', {
    maxBytes: 8_192,
    fetch: (() => Promise.resolve(new Response(body))) as unknown as typeof fetch,
  });
  expect(ok.max_message_length).toBe(65_536);
});
