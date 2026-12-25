import { expect, test } from '@playwright/test';
import { gotoWallet, openDappModal } from './support.ts';

test.describe.configure({ mode: 'serial' });

test('theme switch persists across reload', async ({ page }) => {
  await page.goto('/');
  const button = page.locator('#theme');
  await expect(button).toHaveAttribute('aria-label', 'Switch to dark theme');
  await button.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(button).toHaveAttribute('aria-label', 'Switch to light theme');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#config')).toContainText('"theme": "dark"');

  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await expect(wallet.locator('html')).toHaveAttribute('data-theme', 'dark');
  await wallet.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(wallet.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(wallet.locator('#config')).toContainText('"theme": "light"');
  await wallet.close();
});

test('dapp modal exposes only pairwise session methods', async ({ page }) => {
  await page.goto('/');
  await openDappModal(page);
  const dialog = page.getByRole('dialog');
  await expect(page.locator('.oc-modal')).toHaveAttribute('data-size', 'wide');
  await expect(dialog).toContainText('Connect wallet');
  await expect(dialog).toContainText('Connecting does not approve any request');
  for (const id of ['ercx', 'ercx-accept']) {
    await expect(dialog.locator(`[data-wallet="${id}"]`)).toBeVisible();
  }
  await expect(dialog.locator('[data-wallet="walletconnect"], [data-wallet="nostrconnect"]')).toHaveCount(0);
  await expect(dialog.locator('[data-wallet="ercx"] .oc-wallet-desc')).toBeVisible();
  await expect(dialog.locator('[data-wallet="ercx-accept"] .oc-wallet-desc')).toBeVisible();
});

test('modal closes with Escape and restores focus', async ({ page }) => {
  await page.goto('/');
  const connect = page.getByRole('button', { name: 'Connect wallet' });
  await connect.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(connect).toBeFocused();
});
