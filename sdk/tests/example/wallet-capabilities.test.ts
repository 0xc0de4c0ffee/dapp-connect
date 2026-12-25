import { expect, test } from 'bun:test';
import { hexToBytes } from '@noble/hashes/utils.js';
import { DemoEvmAccount, DemoPublicAccount } from '../../../example/shared/evm-account.ts';
import { DemoWalletCapabilities } from '../../../example/shared/wallet-capabilities.ts';

const key = hexToBytes('11'.repeat(32));

function runtime(approve = true) {
  const account = new DemoEvmAccount(key);
  const approvals: string[] = [];
  const details: string[] = [];
  const contexts: Array<{ method: string; peerPubkey?: string }> = [];
  let changes = 0;
  const capabilities = new DemoWalletCapabilities({
    account: () => account,
    chainId: '0x1',
    approve: async (title, detail, context) => {
      approvals.push(title); details.push(detail);
      contexts.push({ method: context?.method ?? '' });
      return approve;
    },
    onAccountChange: () => { changes++; },
    approvalContext: () => ({ peerPubkey: 'ab'.repeat(32), authority: 'app.wei' }),
  });
  return { account, approvals, details, contexts, capabilities, changes: () => changes };
}

test('demo wallet serves read and manifest capabilities consistently', async () => {
  const { account, capabilities } = runtime();
  expect(await capabilities.request({ method: 'eth_chainId' })).toBe('0x1');
  expect(await capabilities.request({ method: 'eth_accounts' })).toEqual([account.address]);
  expect(await capabilities.request({ method: 'eth_call', params: [{ data: '0x70a08231' }] }))
    .toBe(account.balance().hex);
  expect(await capabilities.request({ method: 'eth_estimateGas', params: [{ data: '0x' }] }))
    .toBe('0x5208');
  const manifest = {
    v: 1 as const,
    chainId: '0x1',
    contracts: [{
      address: account.address,
      functions: [{ signature: 'balanceOf(address)', kind: 'read' as const }],
    }],
  };
  expect(await capabilities.request({ method: 'evm_manifest', params: [{ manifest }] }))
    .toMatchObject({ accepted: true, cid: expect.stringMatching(/^k/) });
  await expect(capabilities.request({ method: 'evm_manifest', params: [{}] })).rejects.toThrow('required');
  await expect(capabilities.request({ method: 'wallet_unknown' })).rejects.toThrow('Unsupported');
  await expect(capabilities.request({ method: 'eth_accounts' }, { chainId: '0x89' }))
    .rejects.toMatchObject({ code: 4901 });
  expect(await capabilities.request({ method: 'eth_accounts' }, { chainId: '0x1' }))
    .toEqual([account.address]);
});

test('demo wallet prompts acknowledgment for untrusted access manifests', async () => {
  const { account, approvals, details, capabilities } = runtime();
  const manifest = {
    v: 1 as const,
    chainId: '0x1',
    contracts: [{
      address: account.address,
      functions: [{ signature: 'balanceOf(address)', kind: 'read' as const }],
    }],
  };
  const result = await capabilities.request({ method: 'evm_manifest', params: [{ manifest }] }) as
    { cid: string; accepted: boolean };
  expect(result.accepted).toBe(true);
  expect(result.cid).toMatch(/^k/);
  expect(approvals).toEqual(['Review access context']);
  expect(details[0]).toContain('Untrusted access context on 0x1: 1 contract(s)');
  expect(details[0]).toContain(result.cid);
  expect(details[0]).toContain('Acknowledgment does not approve future requests');

  const denied = runtime(false);
  await expect(denied.capabilities.request({ method: 'evm_manifest', params: [{ manifest }] }))
    .rejects.toThrow('Rejected by user');
  expect(denied.approvals).toEqual(['Review access context']);

  const malformed = runtime(false);
  await expect(malformed.capabilities.request({
    method: 'evm_manifest',
    params: [{ manifest: { v: 1, chainId: '0x1', contracts: [] } }],
  })).rejects.toThrow('EVM manifest');
  expect(malformed.approvals).toEqual([]);
  await expect(malformed.capabilities.request({ method: 'evm_manifest', params: [{}] }))
    .rejects.toThrow('EVM manifest is required');
  expect(malformed.approvals).toEqual([]);
});

test('demo wallet gates every signing and transaction capability on local approval', async () => {
  const { account, approvals, contexts, capabilities, changes } = runtime();
  expect(await capabilities.request({ method: 'personal_sign', params: ['hello', account.address] }))
    .toMatch(/^0x[0-9a-f]{130}$/);
  expect(await capabilities.request({
    method: 'eth_signTypedData_v4',
    params: [account.address, {
      types: {
        EIP712Domain: [{ name: 'name', type: 'string' }],
        Message: [{ name: 'contents', type: 'string' }],
      },
      primaryType: 'Message',
      domain: { name: 'Demo' },
      message: { contents: 'hello' },
    }],
  })).toMatch(/^0x[0-9a-f]{130}$/);
  expect(await capabilities.request({
    method: 'eth_sendTransaction',
    params: [{ to: account.address, value: '0x0', data: '0x' }],
  })).toMatch(/^0x[0-9a-f]{64}$/);
  expect(approvals).toEqual(['Sign message', 'Sign typed data', 'Send transaction']);
  expect(contexts.map((item) => item.method))
    .toEqual(['personal_sign', 'eth_signTypedData_v4', 'eth_sendTransaction']);
  expect(changes()).toBe(1);
});

test('demo wallet returns an application error when approval is rejected', async () => {
  const { account, capabilities } = runtime(false);
  await expect(capabilities.request({ method: 'personal_sign', params: ['no', account.address] }))
    .rejects.toThrow('Rejected by user');
  await expect(capabilities.request({
    method: 'eth_sendTransaction', params: [{ to: account.address, value: '0x0' }],
  })).rejects.toThrow('Rejected by user');
  expect(account.nonce()).toBe('0x0');
});

test('demo wallet requests a fresh passkey signing key for every signature only', async () => {
  const publicAccount = new DemoPublicAccount(new DemoEvmAccount(key).address);
  let signRequests = 0;
  const capabilities = new DemoWalletCapabilities({
    account: () => publicAccount,
    chainId: '0x1',
    approve: async () => true,
    signWithPasskey: async (operation) => {
      signRequests++;
      const transient = new DemoEvmAccount(key, publicAccount.balance().wei, BigInt(publicAccount.nonce()));
      try {
        return await operation(transient);
      } finally {
        transient.dispose();
      }
    },
  });
  expect(await capabilities.request({ method: 'eth_accounts' })).toEqual([publicAccount.address]);
  expect(await capabilities.request({ method: 'eth_call', params: [{ data: '0x' }] }))
    .toBe(publicAccount.balance().hex);
  expect(await capabilities.request({ method: 'eth_estimateGas', params: [{ data: '0x' }] }))
    .toBe('0x5208');
  expect(signRequests).toBe(0);
  expect(await capabilities.request({ method: 'personal_sign', params: ['hello', publicAccount.address] }))
    .toMatch(/^0x[0-9a-f]{130}$/);
  expect(signRequests).toBe(1);
  expect(await capabilities.request({
    method: 'eth_signTypedData_v4',
    params: [publicAccount.address, {
      types: {
        EIP712Domain: [{ name: 'name', type: 'string' }],
        Message: [{ name: 'contents', type: 'string' }],
      },
      primaryType: 'Message',
      domain: { name: 'Demo' },
      message: { contents: 'hello' },
    }],
  })).toMatch(/^0x[0-9a-f]{130}$/);
  expect(signRequests).toBe(2);
  expect(await capabilities.request({
    method: 'eth_sendTransaction',
    params: [{ to: publicAccount.address, value: '0x0', data: '0x' }],
  })).toMatch(/^0x[0-9a-f]{64}$/);
  expect(signRequests).toBe(3);
});
