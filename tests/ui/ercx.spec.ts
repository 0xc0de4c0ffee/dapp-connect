import { expect, test } from '@playwright/test';
import {
  approveWalletRequest, chooseWallet, expectResult, gotoWallet,
  openDappModal, openWalletModal, pasteAndConnect, startInvite,
} from './support.ts';

test.describe.configure({ mode: 'serial' });

test('signing-only wallet connects, signs, and reconnects', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);

  await wallet.getByRole('link', { name: 'Reference' }).first().click();
  const mode = wallet.locator('#wallet-mode');
  await expect(mode).toHaveText('Switch to signing-only mode');
  await mode.click();
  await expect(mode).toHaveText('Switch to read + sign mode');
  await expect(wallet.locator('#config')).toContainText('"providerMode": "signing-only"');
  await wallet.getByRole('link', { name: 'Overview' }).first().click();

  await openWalletModal(wallet);
  const uri = await startInvite(wallet, 'ercx-wallet-invite');
  expect(uri.startsWith('whisper://')).toBe(true);
  // dag-cbor envelope CID; dag-pb references are rejected by the URI parser.
  const manifest = 'bafyreig5aistsjsjcu5q2x257ylcmgm3vff773otougrk5nncwglqswuky';
  const uriWithMetadata = `${uri}&manifest=${manifest}`;

  await openDappModal(page);
  await chooseWallet(page, 'ercx-accept');
  await pasteAndConnect(page, uriWithMetadata);

  await expect(wallet.locator('#status')).toContainText('Paired over ERC-X (initiator)');
  await expect(page.locator('#status')).toContainText('Connected.');
  await expect(page.locator('#ercx-state')).toHaveText('Active');
  await expect(page.locator('#ercx-reconnect')).toBeEnabled();
  await expect(page.locator('#ercx-metadata')).toContainText(`Manifest hint: ${manifest}`);
  await expect(page.locator('#ercx-metadata')).toContainText('(unverified)');
  await expect(page.locator('#ercx-manifest-preview'))
    .toContainText('Manifest preview unavailable');
  // The signing-only wallet exposes no read provider, but connecting still uses
  // the disclosure account and chain instead of requiring eth_accounts/eth_call.
  await expect(page.locator('#config')).toContainText('"authority"');
  await expect(page.locator('#config')).toContainText('personal_sign');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);

  await page.getByRole('link', { name: 'Reference' }).first().click();
  await page.locator('#ercx-reconnect').click();
  await expect(page.locator('#status')).toContainText('ERC-X reconnect succeeded');
  await expect(page.locator('#ercx-state')).toHaveText('Active');
  await page.getByRole('link', { name: 'Overview' }).first().click();

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);

  await wallet.getByRole('link', { name: 'Reference' }).first().click();
  await wallet.locator('#ercx-reconnect').click();
  await expect(wallet.locator('#status')).toContainText('ERC-X reconnect succeeded');
  await expect(wallet.locator('#ercx-state')).toHaveText('Active');

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(page.locator('#ercx-state')).toHaveText('Idle');
  await wallet.close();
});

test('disclosure warns when authority and origin hosts differ', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);

  await openWalletModal(wallet);
  const uri = await startInvite(wallet, 'ercx-wallet-invite');
  const query = new URLSearchParams(uri.slice(uri.indexOf('?') + 1));
  query.set('origin', 'https://vault.example');
  const mismatchedUri = `whisper://wallet.example:1/?${query.toString()}`;

  await openDappModal(page);
  await chooseWallet(page, 'ercx-accept');
  await pasteAndConnect(page, mismatchedUri);

  await approveWalletRequest(wallet);
  await expect(page.locator('#status')).toContainText('Connected.');
  await page.getByRole('link', { name: 'Reference' }).first().click();
  await expect(page.locator('#ercx-mismatch')).toBeVisible();
  await expect(page.locator('#ercx-mismatch')).toContainText(
    'Authority host wallet.example differs from origin host vault.example',
  );
  await expect(page.locator('#ercx-mismatch')).toContainText('not authorization');

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await wallet.close();
});

test('ERC-X invite pairs through the modal', async ({ page }) => {
  await page.goto('/');
  await openDappModal(page);
  await page.getByRole('button', { name: 'Connection details' }).click();
  await expect(page.getByRole('dialog')).toContainText('Connection details');
  await page.getByRole('button', { name: 'Back' }).click();
  const uri = await startInvite(page, 'ercx');
  expect(uri.startsWith('dapp://')).toBe(true);
  expect(uri).toContain('connect=v1');
  await expect(page.locator('.oc-expiry')).toContainText('Expires in');
  await expect(page.getByRole('button', { name: 'Copy invitation link' })).toBeVisible();

  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  await chooseWallet(wallet, 'ercx-wallet');
  await pasteAndConnect(wallet, uri);

  await expect(wallet.locator('#status')).toContainText('Paired over ERC-X');
  await expect(wallet.locator('#session')).toContainText('personal_sign');
  await approveWalletRequest(wallet);
  await expect(page.locator('#status')).toContainText('Connected.');
  await expect(page.locator('#config')).toContainText('"direction": "initiator"');
  await expect(page.locator('#config')).toContainText('personal_sign');
  await expect(page.getByRole('button', { name: 'Sign message' })).toBeEnabled();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(page.locator('#balance')).toHaveText('—');
  await expect(page.getByRole('button', { name: 'Sign message' })).toBeDisabled();
  await wallet.close();
});

test('reverse ERC-X invite pairs through the modal', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openWalletModal(wallet);
  const uri = await startInvite(wallet, 'ercx-wallet-invite');
  expect(uri.startsWith('whisper://')).toBe(true);
  expect(uri).toContain('connect=v1');
  expect(uri).toContain('role=wallet');

  await openDappModal(page);
  await chooseWallet(page, 'ercx-accept');
  await pasteAndConnect(page, uri);

  await approveWalletRequest(wallet);
  await expect(page.locator('#status')).toContainText('Connected.');
  await expect(wallet.locator('#status')).toContainText('Paired over ERC-X (initiator)');

  await expect(page.locator('#config')).toContainText('"direction": "responder"');
  await expect(page.locator('#config')).toContainText('"authority"');
  await expect(page.locator('#config')).toContainText('"origin"');
  await expect(page.locator('#config')).toContainText('"relays"');
  await expect(page.locator('#config')).toContainText('"methods"');
  await expect(page.locator('#config')).toContainText('personal_sign');

  await page.getByRole('button', { name: 'Sign message' }).click();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await wallet.close();
});

test('a second approval request cannot replace a pending wallet decision', async ({ page }) => {
  await page.goto('/');
  const wallet = await page.context().newPage();
  await gotoWallet(wallet);
  await openDappModal(page);
  const uri = await startInvite(page, 'ercx');
  await openWalletModal(wallet);
  await chooseWallet(wallet, 'ercx-wallet');
  await pasteAndConnect(wallet, uri);
  await expect(wallet.locator('#status')).toContainText('Paired over ERC-X');
  await approveWalletRequest(wallet); // Access-manifest acknowledgement.
  await expect(page.locator('#status')).toContainText('Connected.');

  await page.locator('#personal-sign').click();
  await expect(wallet.locator('#approval')).toBeVisible();
  await page.locator('#typed-data').click();
  await expect(wallet.locator('#approval-title')).toHaveText('Sign message');
  await expect(wallet.locator('#approval')).toBeVisible();
  await approveWalletRequest(wallet);
  await expectResult(page, 'personal_sign', 130);
  await wallet.close();
});
