import { expect, test } from '@playwright/test';
import { MODAL_SOURCE } from './support.ts';

test('ignores a stale connection after the modal is reopened', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    const deferred = () => {
      let resolve!: (value: string) => void;
      const connect = () => new Promise<string>((done) => { resolve = done; });
      return { connect, resolve: (value: string) => resolve(value) };
    };
    const first = deferred();
    const second = deferred();
    const connected: string[] = [];
    const wallet = (id: string, connect: () => Promise<string>) => ({
      id,
      name: id,
      description: id,
      iconBackground: '#000',
      kind: 'nostrconnect' as const,
      input: 'none' as const,
      createConnector: () => ({
        prepare: async () => ({ kind: 'none' as const }),
        connect,
        disconnect: async () => undefined,
      }),
    });
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [
        wallet('first', first.connect),
        wallet('second', second.connect),
      ] }],
      closeOnConnected: false,
      onConnected: (_value, selected) => { connected.push(selected.id); },
    });
    const tick = () => new Promise((done) => setTimeout(done, 0));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="first"]')!.click();
    await tick();
    modal.close();
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="second"]')!.click();
    await tick();
    first.resolve('stale');
    await tick();
    second.resolve('current');
    await tick();
    modal.close();
    return connected;
  }, MODAL_SOURCE);

  expect(result).toEqual(['second']);
});

test('back cancels a pending QR connection', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    let resolve!: (value: string) => void;
    let disconnects = 0;
    const connected: string[] = [];
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'qr',
        name: 'QR wallet',
        description: 'QR test',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'qr',
        createConnector: () => ({
          prepare: async () => ({ kind: 'qr' as const, uri: 'modal-race-test' }),
          connect: () => new Promise<string>((done) => { resolve = done; }),
          disconnect: async () => { disconnects++; },
        }),
      }] }],
      closeOnConnected: false,
      onConnected: (_value, wallet) => { connected.push(wallet.id); },
    });
    const tick = () => new Promise((done) => setTimeout(done, 20));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="qr"]')!.click();
    await tick();
    document.querySelector<HTMLButtonElement>('.oc-flow-head button')!.click();
    await tick();
    resolve('late');
    await tick();
    const modalOpen = Boolean(document.querySelector('.oc-modal'));
    modal.close();
    return { connected, disconnects, modalOpen };
  }, MODAL_SOURCE);

  expect(result.connected).toEqual([]);
  expect(result.disconnects).toBeGreaterThan(0);
  expect(result.modalOpen).toBe(true);
});

test('keeps a connected state when closeOnConnected is false', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'ready',
        name: 'Ready wallet',
        description: 'Ready',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'none',
        createConnector: () => ({
          prepare: async () => ({ kind: 'none' as const }),
          connect: async () => 'ok',
          disconnect: async () => undefined,
        }),
      }] }],
      closeOnConnected: false,
    });
    const tick = () => new Promise((done) => setTimeout(done, 20));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="ready"]')!.click();
    await tick();
    const text = document.querySelector('.oc-connected')?.textContent ?? '';
    const modalOpen = Boolean(document.querySelector('.oc-modal'));
    modal.close();
    return { text, modalOpen };
  }, MODAL_SOURCE);

  expect(result.modalOpen).toBe(true);
  expect(result.text).toContain('Connected');
  expect(result.text).toContain('Ready wallet');
});

test('reports the selected wallet when connection fails', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    let reportedWallet: string | undefined;
    let disconnects = 0;
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'failing',
        name: 'Failing wallet',
        description: 'Fails to connect',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'none',
        createConnector: () => ({
          prepare: async () => ({ kind: 'none' as const }),
          connect: async () => { throw new Error('Connection rejected'); },
          disconnect: async () => { disconnects++; },
        }),
      }] }],
      onError: (_error, wallet) => { reportedWallet = wallet?.id; },
    });
    const tick = () => new Promise((done) => setTimeout(done, 20));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="failing"]')!.click();
    await tick();
    const error = document.querySelector('.oc-status[data-error="true"]')?.textContent;
    modal.close();
    return { reportedWallet, disconnects, error };
  }, MODAL_SOURCE);

  expect(result.reportedWallet).toBe('failing');
  expect(result.disconnects).toBeGreaterThan(0);
  expect(result.error).toContain('Connection rejected');
});

test('close is idempotent while onConnected is pending', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    let release!: () => void;
    const connected = new Promise<void>((resolve) => { release = resolve; });
    let closes = 0;
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'slow-callback',
        name: 'Slow callback',
        description: 'Waits in onConnected',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'none',
        createConnector: () => ({
          prepare: async () => ({ kind: 'none' as const }),
          connect: async () => 'ok',
          disconnect: async () => undefined,
        }),
      }] }],
      closeOnConnected: false,
      onConnected: async () => connected,
      onClose: () => { closes++; },
    });
    const tick = () => new Promise((done) => setTimeout(done, 20));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="slow-callback"]')!.click();
    await tick();
    modal.close();
    modal.close();
    release();
    await tick();
    return {
      closes,
      modalOpen: modal.isOpen,
      connectedScreen: Boolean(document.querySelector('.oc-connected')),
    };
  }, MODAL_SOURCE);

  expect(result).toEqual({ closes: 1, modalOpen: false, connectedScreen: false });
});

test('expiry clears the waiting state and reports the selected wallet', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    let reportedWallet: string | undefined;
    let disconnects = 0;
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'expiring',
        name: 'Expiring wallet',
        description: 'Expires',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'qr',
        createConnector: () => ({
          prepare: async () => ({ kind: 'qr' as const, uri: 'expiring-invitation' }),
          connect: () => new Promise(() => undefined),
          disconnect: async () => { disconnects++; },
        }),
      }] }],
      pairingTtlMs: 0,
      onError: (_error, wallet) => { reportedWallet = wallet?.id; },
    });
    const tick = () => new Promise((done) => setTimeout(done, 30));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="expiring"]')!.click();
    await tick();
    const status = document.querySelector('.oc-status');
    const result = {
      reportedWallet,
      disconnects,
      status: status?.textContent,
      error: status?.getAttribute('data-error'),
      spinning: Boolean(status?.querySelector('.oc-spinner')),
    };
    modal.close();
    return result;
  }, MODAL_SOURCE);

  expect(result.reportedWallet).toBe('expiring');
  expect(result.disconnects).toBeGreaterThan(0);
  expect(result.status).toBe('Invitation expired');
  expect(result.error).toBe('true');
  expect(result.spinning).toBe(false);
});

test('ignores QR scan failures after returning to the wallet list', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (url) => {
    const { ConnectModal } = await import(url) as typeof import('../../sdk/src/ui/modal');
    let errors = 0;
    const modal = new ConnectModal({
      groups: [{ groupName: 'Test', wallets: [{
        id: 'scanner',
        name: 'Scanner',
        description: 'Scans a QR image',
        iconBackground: '#000',
        kind: 'nostrconnect',
        input: 'paste',
        createConnector: () => ({
          prepare: async () => ({ kind: 'paste' as const }),
          connect: async () => 'ok',
          disconnect: async () => undefined,
        }),
      }] }],
      onError: () => { errors++; },
    });
    const tick = () => new Promise((done) => setTimeout(done, 30));
    modal.open();
    document.querySelector<HTMLButtonElement>('[data-wallet="scanner"]')!.click();
    await tick();
    const scan = document.querySelector<HTMLInputElement>('.oc-file input')!;
    const transfer = new DataTransfer();
    transfer.items.add(new File(['not an image'], 'invalid.png', { type: 'image/png' }));
    scan.files = transfer.files;
    scan.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('.oc-flow-head button')!.click();
    await tick();
    const result = {
      errors,
      walletVisible: Boolean(document.querySelector('[data-wallet="scanner"]')),
      strayBack: Boolean(document.querySelector('.oc-body > .oc-button.secondary')),
    };
    modal.close();
    return result;
  }, MODAL_SOURCE);

  expect(result).toEqual({ errors: 0, walletVisible: true, strayBack: false });
});
