import { expect, test } from 'bun:test';
import { hexToBytes } from '@noble/hashes/utils.js';
import { DemoEvmAccount } from '../../../example/shared/evm-account.ts';
import {
  PASSKEY_PRF_SALT, PASSKEY_STORAGE_KEY, loadPasskeys, loginPasskey,
  registerPasskey, savePasskey,
} from '../../../example/shared/passkey-wallet.ts';

const key = hexToBytes('11'.repeat(32));
const prf = () => key.buffer.slice(0) as ArrayBuffer;

function credential(rawId: Uint8Array, prf: unknown) {
  return {
    rawId: rawId.buffer,
    getClientExtensionResults: () => ({ prf }),
  } as unknown as PublicKeyCredential;
}

test('passkey registration derives an in-memory account from PRF output', async () => {
  let request: unknown;
  const result = await registerPasskey('main', {
    rpId: 'localhost',
    credentials: {
      create: async (options) => {
        request = options;
        return credential(Uint8Array.of(1, 2, 3), {
          enabled: true, results: { first: prf() },
        });
      },
      get: async () => null,
    },
  });
  expect(result.credentialId).toBe('AQID');
  const address = new DemoEvmAccount(key).address;
  expect(result.address).toBe(address);
  expect(result.account?.address).toBe(address);
  const publicKey = (request as { publicKey: { extensions: { prf: { eval: { first: Uint8Array } } } } }).publicKey;
  expect([...publicKey.extensions.prf.eval.first]).toEqual([...PASSKEY_PRF_SALT]);
  expect(result.account?.personalSign('hello')).toMatch(/^0x[0-9a-f]{130}$/);
});

test('passkey login uses saved credential PRF and reports missing PRF', async () => {
  const login = await loginPasskey({
    rpId: 'localhost',
    credentialId: 'AQID',
    credentials: {
      create: async () => null,
      get: async () => credential(Uint8Array.of(1, 2, 3), {
        resultsByCredential: { AQID: { first: prf() } },
      }),
    },
  });
  expect(login.credentialId).toBe('AQID');
  expect(login.address).toBe(new DemoEvmAccount(key).address);
  await expect(loginPasskey({
    rpId: 'localhost',
    credentials: {
      create: async () => null,
      get: async () => credential(Uint8Array.of(1), {}),
    },
  })).rejects.toThrow('PRF result not returned');
});

test('passkey storage keeps only credential IDs and addresses', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (name: string) => map.get(name) ?? null,
    setItem: (name: string, value: string) => { map.set(name, value); },
  };
  const address = new DemoEvmAccount(key).address;
  savePasskey('main', { credentialId: 'AQID', address }, storage);
  expect(loadPasskeys(storage)).toEqual({ main: { credentialId: 'AQID', address } });
  const stored = JSON.parse(map.get(PASSKEY_STORAGE_KEY)!);
  expect(JSON.stringify(stored)).not.toContain('private');
  expect(JSON.stringify(stored)).not.toContain('prf');
  expect(Object.keys(stored.main).sort()).toEqual(['address', 'credentialId']);
  expect(stored.main).toEqual({ credentialId: 'AQID', address });
});
