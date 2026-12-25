import { expect, test } from 'bun:test';
import { manifestCid, parseAccessManifest } from '@dapp-connect/sdk/evm';
import { createDemoConfig } from '../../../example/shared/config.ts';
import { requestVaultContext } from '../../../example/shared/vault-context.ts';

const account = `0x${'11'.repeat(20)}`;

test('vault context requests manifest approval before reading balance', async () => {
  const calls: string[] = [];
  const requester = {
    async request(request: { method: string; params?: unknown }) {
      calls.push(request.method);
      if (request.method === 'evm_manifest') {
        const manifest = (request.params as { manifest: unknown }).manifest;
        return { cid: manifestCid(parseAccessManifest(manifest)), accepted: true };
      }
      if (request.method === 'eth_call') return `0x${'0'.repeat(63)}1`;
      throw new Error(`unexpected ${request.method}`);
    },
  };
  const config = createDemoConfig();
  const result = await requestVaultContext(requester, config, account);
  expect(result.balance).toBe('1');
  expect(result.cid).toMatch(/^k/);
  expect(calls).toEqual(['evm_manifest', 'eth_call']);
});

test('rejected vault approval fails before claiming balance', async () => {
  const calls: string[] = [];
  const requester = {
    async request(request: { method: string }) {
      calls.push(request.method);
      if (request.method === 'evm_manifest') throw new Error('Rejected by user');
      throw new Error('balance must not be requested after rejection');
    },
  };
  await expect(requestVaultContext(requester, createDemoConfig(), account))
    .rejects.toThrow('Rejected by user');
  expect(calls).toEqual(['evm_manifest']);
});
