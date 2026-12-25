import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseConnectorUri } from 'dapp-connect/ercx';

const vector = JSON.parse(readFileSync(
  new URL('../../tests/fixtures/ercx/conformance.json', import.meta.url),
  'utf8',
)) as { uri: string; secret: string };

test('SDK and core share the same ERC-X URI conformance vector', () => {
  const parsed = parseConnectorUri(vector.uri);
  expect(parsed).toMatchObject({
    scheme: 'dapp',
    authority: 'app.eth',
    chainId: 137,
    secret: vector.secret,
    origin: 'https://app.example',
    methods: ['eth_call', 'personal_sign'],
  });
});
