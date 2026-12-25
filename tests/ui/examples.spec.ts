import { expect, test } from '@playwright/test';
import {
  approveWalletRequest, chooseWallet, expectResult, gotoWallet, openDappModal,
  openWalletModal, pasteAndConnect, rejectWalletRequest, startInvite, unlockWallet,
} from './support.ts';

test.describe.configure({ mode: 'serial' });

async function pairDappInvite(page: import('@playwright/test').Page) {
  await page.goto('/');
  await openDappModal(page);
  const uri = await startInvite(page, 'ercx');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  await chooseWallet(wallet, 'ercx-wallet');
  await pasteAndConnect(wallet, uri);
  await expect(wallet.locator('#status')).toContainText('Paired over ERC-X');
  await approveWalletRequest(wallet); // access-manifest acknowledgement
  await expect(page.locator('#status')).toContainText('Connected.');
  return wallet;
}

test('rejecting a signature keeps the session active and can be retried', async ({ page }) => {
  const wallet = await pairDappInvite(page);
  await page.getByRole('button', { name: 'Sign message' }).click();
  await rejectWalletRequest(wallet);
  await expect(wallet.locator('#approval')).toBeHidden();
  await expect(wallet.locator('#request-state')).toHaveText('Rejected');
  await expect(page.locator('#ercx-state')).toHaveText('Active');
  await expect(wallet.locator('#config')).toContainText('"nonce": "0x0"');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);
  await wallet.close();
});

test('signing-only wallet negotiates a reduced method list on the dapp', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await wallet.getByRole('link', { name: 'Reference' }).first().click();
  await wallet.locator('#wallet-mode').click();
  await expect(wallet.locator('#wallet-mode')).toHaveText('Switch to read + sign mode');
  await openWalletModal(wallet);
  const uri = await startInvite(wallet, 'ercx-wallet-invite');
  await openDappModal(page);
  await chooseWallet(page, 'ercx-accept');
  await pasteAndConnect(page, uri);
  // Signing-only mode exposes no evm_manifest handler, so pairing completes
  // without an access-manifest approval prompt; only signing stays gated.
  await expect(page.locator('#ercx-state')).toHaveText('Active');
  const permissions = page.locator('#permissions');
  await expect(permissions).toContainText('personal_sign');
  await expect(permissions).not.toContainText('eth_call');
  await expect(permissions).not.toContainText('eth_accounts');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);
  await wallet.close();
});

test('wallet disconnect and lock clear session, account, and stale preview state', async ({ page }) => {
  const wallet = await pairDappInvite(page);
  const firstConfig = await wallet.locator('#config').textContent();
  await wallet.getByRole('button', { name: 'Disconnect dapp' }).click();
  await expect(wallet.locator('#session-state')).toHaveText('Idle');
  await expect(wallet.locator('#session')).toContainText('No dapp paired yet');
  await wallet.getByRole('button', { name: 'Lock wallet', exact: true }).click();
  await expect(wallet.locator('#session-state')).toHaveText('Idle');
  await expect(wallet.locator('#account')).toHaveText('Locked');
  const lockedConfig = await wallet.locator('#config').textContent();
  expect(lockedConfig).not.toBe(firstConfig);
  expect(lockedConfig).toContain('"evmAddress": null');
  await expect(wallet.locator('#ercx-manifest-preview')).toBeHidden();
  await unlockWallet(wallet);
  await expect(wallet.locator('#config')).toContainText('"evmAddress"');
  await wallet.close();
});
