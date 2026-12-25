import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

/** Wallet demo URL; follows the same port override as playwright.config.ts. */
export const WALLET_URL = process.env.DEMO_WALLET_URL ??
  `http://localhost:${process.env.PW_WALLET_PORT ?? '5174'}`;

/** Source URL used by the modal race tests to import the real UI module. */
const modalPath = fileURLToPath(new URL('../sdk/src/ui/modal.ts', import.meta.url));
export const MODAL_SOURCE = `/@fs${modalPath}`;

export async function openDappModal(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function installPasskeyStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const master = new Uint8Array(32).fill(0x11);
    const rawId = Uint8Array.of(1, 2, 3, 4);
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        create: async () => ({
          rawId: rawId.slice().buffer,
          getClientExtensionResults: () => ({
            prf: { enabled: true, results: { first: master.slice().buffer } },
          }),
        }),
        get: async (options: CredentialRequestOptions) => {
          const allowed = (options.publicKey?.allowCredentials ?? [])[0]?.id;
          const id = allowed instanceof Uint8Array ? allowed : rawId;
          return {
            rawId: id.slice().buffer,
            getClientExtensionResults: () => ({
              prf: { enabled: true, results: { first: master.slice().buffer } },
            }),
          };
        },
      },
    });
  });
}

export async function unlockWallet(page: Page): Promise<void> {
  await page.locator('#passkey-unlock').click();
  await expect(page.locator('#account')).not.toHaveText('Locked');
}

export async function gotoWallet(page: Page): Promise<void> {
  await installPasskeyStub(page);
  await page.goto(WALLET_URL);
  await unlockWallet(page);
}

export async function openWalletModal(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Connect dapp' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

/** Select a wallet entry in the open modal. */
export async function chooseWallet(page: Page, id: string): Promise<void> {
  await page.getByRole('dialog').locator(`[data-wallet="${id}"]`).click();
}

/** Paste a connection URI and submit the modal's connect action. */
export async function pasteAndConnect(page: Page, uri: string): Promise<void> {
  await page.locator('.oc-uri').fill(uri);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

/** Choose a QR/invite wallet entry and return the generated URI. */
export async function startInvite(page: Page, id: string): Promise<string> {
  await chooseWallet(page, id);
  return page.locator('.oc-uri').inputValue();
}

export async function approveWalletRequest(wallet: Page): Promise<void> {
  await expect(wallet.locator('#approval')).toBeVisible();
  await wallet.getByRole('button', { name: 'Approve' }).click();
}

export async function rejectWalletRequest(wallet: Page): Promise<void> {
  await expect(wallet.locator('#approval')).toBeVisible();
  await wallet.getByRole('button', { name: 'Reject' }).click();
}

/** Assert a method result line and its hex signature/hash. */
export async function expectResult(
  page: Page,
  method: string,
  digits: 64 | 130,
): Promise<void> {
  await expect(page.locator('#status')).toContainText(method);
  await expect(page.locator('#status')).toContainText(new RegExp(`0x[0-9a-f]{${digits}}`));
}
