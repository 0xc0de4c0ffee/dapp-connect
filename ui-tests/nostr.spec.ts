import { expect, test } from '@playwright/test';
import {
  approveWalletRequest, chooseWallet, expectResult, gotoWallet,
  openDappModal, openWalletModal, pasteAndConnect, startInvite,
} from './support.ts';

test.describe.configure({ mode: 'serial' });

test('Nostr Connect pairs through the modal', async ({ page }) => {
  await page.goto('/');
  await openDappModal(page);
  const uri = await startInvite(page, 'nostrconnect');
  expect(uri.startsWith('nostrconnect://')).toBe(true);

  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  await expect(wallet.locator('.oc-modal')).toHaveAttribute('data-size', 'compact');
  await chooseWallet(wallet, 'link');
  await pasteAndConnect(wallet, uri);

  await expect(wallet.locator('#status')).toContainText('Paired with dapp');
  await expect(page.locator('#status')).toContainText('Connected. User pubkey');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await expect(wallet.locator('#approval')).toBeVisible();
  await wallet.getByRole('button', { name: 'Reject' }).click();
  await expect(page.locator('#status')).toContainText('personal_sign failed');
  await expect(wallet.locator('#request-state')).toHaveText('Rejected');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);

  await page.getByRole('button', { name: 'Sign typed data' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'eth_signTypedData_v4', 130);

  await page.getByRole('button', { name: 'Send' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'eth_sendTransaction', 64);
  await expect(page.locator('#balance')).toHaveText('2.49 ETH');

  await page.getByRole('button', { name: 'Sign event' }).click();
  await approveWalletRequest(wallet);
  await expect(page.locator('#status')).toContainText('Signed event');

  await page.reload();
  await expect(page.locator('#balance')).toHaveText('—');
  await expect(page.locator('#request-state')).toHaveText('Reconnect');
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();

  await wallet.reload();
  await expect(wallet.locator('#status')).toContainText('Restored session');
  await expect(wallet.locator('#session')).toContainText('personal_sign');
  await wallet.close();
});

test('reverse bunker invite pairs through the modal', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  const uri = await startInvite(wallet, 'bunker-invite');
  expect(uri.startsWith('bunker://')).toBe(true);

  await openDappModal(page);
  await chooseWallet(page, 'bunker-link');
  await pasteAndConnect(page, uri);

  await expect(page.locator('#status')).toContainText('Connected. User pubkey');
  await expect(wallet.locator('#status')).toContainText('Paired with dapp');
  await wallet.close();
});

test('invalid wallet links show an inline error', async ({ page }) => {
  await gotoWallet(page);
  await openWalletModal(page);
  await chooseWallet(page, 'link');
  await pasteAndConnect(page, 'not-a-connection-uri');
  await expect(page.getByRole('dialog').locator('.oc-status[data-error="true"]'))
    .toContainText('Connection URI is invalid');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('dialog').locator('[data-wallet="link"]')).toBeVisible();
});
