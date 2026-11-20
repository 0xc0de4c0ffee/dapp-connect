import { expect, test } from 'bun:test';
import {
  ERC_X_DEFAULT_LIMITS,
  ercXRelayInfoUrl,
  fetchErcXRelayInfo,
  mergeErcXRelayLimits,
  parseErcXRelayInfo,
} from 'dapp-connect/ercx';

test('NIP-11 relay URL and limitation fields are normalized', () => {
  expect(ercXRelayInfoUrl('wss://relay.example/')).toBe('https://relay.example/');
  expect(ercXRelayInfoUrl('ws://localhost:4444/relay')).toBe('http://localhost:4444/relay');
  expect(parseErcXRelayInfo({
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
  expect(mergeErcXRelayLimits([
    { max_message_length: 8_000, max_content_length: 4_000 },
    { max_message_length: 6_000, max_event_tags: 16, created_at_lower_limit: 996_400 },
  ], ERC_X_DEFAULT_LIMITS, 1_000_000)).toEqual({
    ...ERC_X_DEFAULT_LIMITS,
    maxMessageBytes: 6_000,
    maxContentChars: 4_000,
    maxEventTags: 16,
    maxPastSeconds: 3_600,
  });
});

test('NIP-11 fetch reads the standard limitation object and validates bounds', async () => {
  const info = await fetchErcXRelayInfo('wss://relay.example', {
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
  await expect(fetchErcXRelayInfo('wss://relay.example', {
    fetch: (() => Promise.resolve(new Response('no', { status: 500 }))) as unknown as typeof fetch,
  })).rejects.toThrow('relay info');
  expect(() => parseErcXRelayInfo([])).toThrow('relay info');
  expect(() => parseErcXRelayInfo({ limitation: 'invalid' })).toThrow('limitation');
  expect(() => parseErcXRelayInfo({ supported_nips: ['40'] })).toThrow('supported_nips');
  expect(parseErcXRelayInfo({ limitation: { created_at_lower_limit: 0 } }))
    .toEqual({ created_at_lower_limit: 0 });
  expect(mergeErcXRelayLimits([{ created_at_lower_limit: 0 }], ERC_X_DEFAULT_LIMITS, 1_000_000)
    .maxPastSeconds).toBe(ERC_X_DEFAULT_LIMITS.maxPastSeconds);
  expect(mergeErcXRelayLimits([{ created_at_lower_limit: 999_940 }],
    ERC_X_DEFAULT_LIMITS, 1_000_000).maxPastSeconds).toBe(60);
  // NIP-11 implementations use both an absolute timestamp and a relative
  // past offset under the same field; apply whichever is stricter.
  expect(mergeErcXRelayLimits([{ created_at_lower_limit: 3_600 }],
    ERC_X_DEFAULT_LIMITS, 1_000_000_000).maxPastSeconds).toBe(3_600);
  expect(mergeErcXRelayLimits([{ created_at_lower_limit: 3_600 }],
    ERC_X_DEFAULT_LIMITS, 1_750_000_000).maxPastSeconds).toBe(3_600);
});

test('NIP-11 fetch rejects oversized response bodies before parsing', async () => {
  const body = JSON.stringify({
    limitation: { max_message_length: 65_536 },
    padding: 'x'.repeat(4_096),
  });
  await expect(fetchErcXRelayInfo('wss://relay.example', {
    maxBytes: 1_024,
    fetch: (() => Promise.resolve(new Response(body))) as unknown as typeof fetch,
  })).rejects.toThrow('too large');
  const ok = await fetchErcXRelayInfo('wss://relay.example', {
    maxBytes: 8_192,
    fetch: (() => Promise.resolve(new Response(body))) as unknown as typeof fetch,
  });
  expect(ok.max_message_length).toBe(65_536);
});
