import { expect, test } from 'bun:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { DemoEvmAccount, DemoPublicAccount } from '../../../example/shared/evm-account.ts';

const key = hexToBytes('11'.repeat(32));

function verifyPersonal(account: DemoEvmAccount, message: string, signature: string): boolean {
  const bytes = utf8ToBytes(message);
  const digest = keccak_256(utf8ToBytes(
    `\x19Ethereum Signed Message:\n${bytes.length}${message}`,
  ));
  const compact = hexToBytes(signature.slice(2, -2));
  return secp256k1.verify(compact, digest, secp256k1.getPublicKey(account.key), {
    prehash: false, format: 'compact',
  });
}

test('demo account derives a real EIP-55 address and signs EIP-191 messages', () => {
  const account = new DemoEvmAccount(key);
  expect(account.address).toBe('0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A');
  expect(account.address).toMatch(/^0x[0-9a-fA-F]{40}$/);

  const signature = account.personalSign('hello');
  expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
  expect(['1b', '1c']).toContain(signature.slice(-2));
  expect(verifyPersonal(account, 'hello', signature)).toBe(true);
  expect(verifyPersonal(account, 'changed', signature)).toBe(false);
});

test('demo account signs typed data and statefully processes transactions', () => {
  const account = new DemoEvmAccount(key, 2n * 10n ** 18n);
  const typed = account.signTypedData({
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      Message: [{ name: 'contents', type: 'string' }],
    },
    primaryType: 'Message',
    domain: {
      name: 'Demo', version: '1', chainId: 1, verifyingContract: account.address,
    },
    message: { contents: 'hello' },
  });
  expect(typed).toMatch(/^0x[0-9a-f]{130}$/);
  expect(typed).not.toBe(account.personalSign('hello'));

  expect(account.nonce()).toBe('0x0');
  const hash = account.sendTransaction({
    to: account.address,
    value: '0x2386f26fc10000',
    data: '0x',
    gas: account.estimateGas({ data: '0x' }),
  });
  expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
  expect(account.nonce()).toBe('0x1');
  expect(account.balance().wei).toBe(199n * 10n ** 16n);
  expect(account.call('0x70a08231')).toBe(account.balance().hex);
  expect(() => account.sendTransaction({
    to: account.address,
    value: `0x${(account.balance().wei + 1n).toString(16)}`,
  })).toThrow('Insufficient demo balance');
});

test('demo account disposes transient key material and public account keeps reads', () => {
  const account = new DemoEvmAccount(key);
  expect(account.key.some((byte) => byte !== 0)).toBe(true);
  account.dispose();
  expect(account.key.every((byte) => byte === 0)).toBe(true);
  const publicAccount = new DemoPublicAccount(account.address, 2n * 10n ** 18n, 3n);
  expect(publicAccount.balance().display).toBe('2');
  expect(publicAccount.nonce()).toBe('0x3');
  expect(publicAccount.call('0x')).toBe(publicAccount.balance().hex);
  expect(publicAccount.estimateGas({ data: '0x' })).toBe('0x5208');
});
