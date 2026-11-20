import { expect, test } from '@playwright/test';
import {
  approveWalletRequest, chooseWallet, expectResult, gotoWallet,
  openDappModal, openWalletModal, pasteAndConnect, startInvite,
} from './support.ts';

test('WalletConnect pairs over the localhost relay', async ({ page }) => {
  await page.goto('/');
  await openDappModal(page);
  const uri = await startInvite(page, 'walletconnect');
  expect(uri.startsWith('wc:')).toBe(true);

  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  await chooseWallet(wallet, 'walletconnect');
  await pasteAndConnect(wallet, uri);

  await expect(page.locator('#status')).toContainText('Connected via WalletConnect');
  await expect(wallet.locator('#status')).toContainText('Connected via WalletConnect');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);

  await page.getByRole('button', { name: 'Sign typed data' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'eth_signTypedData_v4', 130);

  await page.getByRole('button', { name: 'Send' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'eth_sendTransaction', 64);
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(page.locator('#session-state')).toHaveText('Idle');
  await wallet.close();
});
