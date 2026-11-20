import { expect, test } from 'bun:test';
import { resolveProxy } from '@dapp-connect/sdk/evm';

const ERC1967_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const UUPS_SLOT = '0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7';
const target = '0x1000000000000000000000000000000000000000';
const implementation = '0x2000000000000000000000000000000000000000';
const masterCopy = '0x3000000000000000000000000000000000000000';
const zero = `0x${'0'.repeat(64)}`;
const word = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`;

function reader(storage: Record<string, string> = {}, calls: Record<string, string> = {}) {
  return {
    storage: async (to: string, slot: string) => storage[`${to}:${slot}`] ?? zero,
    code: async (to: string) => calls[`${to}:code`] ?? '0x',
    call: async (to: string, data: string) => {
      const result = calls[`${to}:${data}`];
      if (result === undefined) throw new Error('revert');
      return result;
    },
  };
}

test('resolves EIP-1967 storage and follows multiple hops', async () => {
  // Literal EIP-1967 vector, independent of the exported implementation constant.
  expect(ERC1967_SLOT).toBe(
    '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  );
  expect((ERC1967_SLOT.length - 2) / 2).toBe(32);
  const result = await resolveProxy(target, reader({
    [`${target}:${ERC1967_SLOT}`]: word(implementation),
    [`${implementation}:${ERC1967_SLOT}`]: word(masterCopy),
  }));
  expect(result).toEqual({ kind: 'erc1967', implementation: masterCopy, hops: 2 });
});

test('strictly recognizes canonical EIP-1167 runtime bytecode', async () => {
  const code = `0x363d3d373d3d3d363d73${implementation.slice(2)}5af43d82803e903d91602b57fd5bf3`;
  expect(await resolveProxy(target, reader({}, { [`${target}:code`]: code })))
    .toEqual({ kind: 'erc1167', implementation, hops: 1 });
  expect(await resolveProxy(target, reader({}, { [`${target}:code`]: `${code}00` }))).toBeUndefined();
});

test('uses UUPS, implementation(), and masterCopy() fallbacks', async () => {
  expect(await resolveProxy(target, reader({ [`${target}:${UUPS_SLOT}`]: word(implementation) })))
    .toEqual({ kind: 'erc1967', implementation, hops: 1 });
  expect(await resolveProxy(target, reader({}, { [`${target}:0x5c60da1b`]: word(implementation) })))
    .toEqual({ kind: 'implementation', implementation, hops: 1 });
  expect(await resolveProxy(target, reader({}, { [`${target}:0xa619486e`]: word(masterCopy) })))
    .toEqual({ kind: 'masterCopy', implementation: masterCopy, hops: 1 });
});

test('rejects malformed addresses and ABI responses', async () => {
  expect(await resolveProxy('nope', reader())).toBeUndefined();
  expect(await resolveProxy(target, reader({ [`${target}:${ERC1967_SLOT}`]: word(masterCopy).slice(2) })))
    .toBeUndefined();
  expect(await resolveProxy(target, reader({ [`${target}:${ERC1967_SLOT}`]: `0x01${'0'.repeat(62)}` })))
    .toBeUndefined();
});

test('detects loops and bounds resolution hops', async () => {
  expect(await resolveProxy(target, reader({ [`${target}:${ERC1967_SLOT}`]: word(target) }))).toBeUndefined();
  expect(await resolveProxy(target, reader({ [`${target}:${ERC1967_SLOT}`]: word(implementation) }), { maxHops: 0 }))
    .toBeUndefined();
});
