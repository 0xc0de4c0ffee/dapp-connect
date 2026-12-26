import { afterEach, describe, expect, test } from 'bun:test';
import { createAttentionController } from '../../../example/shared/attention.ts';

function memoryStore() {
  const map = new Map<string, unknown>();
  return {
    get<T>(key: string, fallback: T): T {
      return map.has(key) ? (map.get(key) as T) : fallback;
    },
    set(key: string, value: unknown): void {
      map.set(key, value);
    },
  };
}

describe('example attention controller', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  afterEach(() => {
    (globalThis as { document?: unknown }).document = originalDocument;
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  test('blinks document title on startAlert and restores base title on stopAlert', async () => {
    const docListeners = new Map<string, () => void>();
    const winListeners = new Map<string, () => void>();
    const fakeDocument = {
      title: 'Dapp Connect — Passkey Wallet',
      hidden: false,
      hasFocus: () => true,
      addEventListener: (event: string, fn: () => void) => { docListeners.set(event, fn); },
    };
    const fakeWindow = {
      addEventListener: (event: string, fn: () => void) => { winListeners.set(event, fn); },
    };
    (globalThis as { document?: unknown }).document = fakeDocument;
    (globalThis as { window?: unknown }).window = fakeWindow;

    const controller = createAttentionController(memoryStore());
    expect(controller.notificationState()).toBe('unsupported');

    controller.startAlert('Approval required', { persistent: true });
    expect(fakeDocument.title).toBe('● Approval required — Dapp Connect — Passkey Wallet');

    // Focusing a persistent alert does not clear it until resolved.
    winListeners.get('focus')?.();
    expect(fakeDocument.title).toContain('Approval required');

    controller.stopAlert();
    expect(fakeDocument.title).toBe('Dapp Connect — Passkey Wallet');

    // Transient pulse only activates when tab is hidden/unfocused and clears on focus.
    controller.pulseAlert('Session ended');
    expect(fakeDocument.title).toBe('Dapp Connect — Passkey Wallet');

    fakeDocument.hidden = true;
    controller.pulseAlert('Session ended');
    expect(fakeDocument.title).toBe('● Session ended — Dapp Connect — Passkey Wallet');

    fakeDocument.hidden = false;
    docListeners.get('visibilitychange')?.();
    expect(fakeDocument.title).toBe('Dapp Connect — Passkey Wallet');
  });
});
