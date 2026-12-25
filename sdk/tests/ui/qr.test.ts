import { expect, test } from 'bun:test';
import { decodeQrImage, drawQr, qrDataUrl, qrMatrix } from '@dapp-connect/sdk';

test('QR options validate bounds and logo overrides ECC', () => {
  expect(() => qrMatrix('')).toThrow('required');
  expect(() => qrMatrix('x', { size: 32 })).toThrow('QR size');
  expect(() => qrMatrix('x', { margin: 0 })).toThrow('QR margin');
  expect(() => qrMatrix('x', { margin: 100 })).toThrow('QR margin');
  expect(() => qrMatrix('x', { logoPadding: 2 })).toThrow('padding');
  const matrix = qrMatrix('x', { size: 128, margin: 1, logo: 'logo.png', foreground: '#000', background: '#fff' });
  expect(matrix.length).toBeGreaterThan(5);
});

test('drawQr paints canvas modules and rejects unavailable context', async () => {
  const calls: Array<{ fill: number; image: number }> = [];
  let fillStyle = '';
  const context = {
    get fillStyle() { return fillStyle; },
    set fillStyle(value: string) { fillStyle = value; },
    fillRect: () => { calls.push({ fill: calls.length, image: 0 }); },
    drawImage: () => { calls.push({ fill: 0, image: 1 }); },
  };
  const canvas = {
    width: 0, height: 0, getContext: () => context,
  } as unknown as HTMLCanvasElement;
  await drawQr(canvas, 'hello', { size: 160, margin: 2 });
  expect(canvas.width).toBeGreaterThan(0);
  expect(canvas.height).toBe(canvas.width);
  expect(calls.length).toBeGreaterThan(10);

  const unavailable = {
    width: 0, height: 0, getContext: () => null,
  } as unknown as HTMLCanvasElement;
  await expect(drawQr(unavailable, 'hello')).rejects.toThrow('context');
});

test('drawQr draws a centered logo and decodeQrImage requires browser globals', async () => {
  const draws: unknown[] = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      fillStyle: '', fillRect: () => undefined, drawImage: (...args: unknown[]) => { draws.push(args); },
    }),
  } as unknown as HTMLCanvasElement;
  const originalImage = globalThis.Image;
  class FakeImage {
    crossOrigin = '';
    onload: (() => void) | undefined;
    onerror: (() => void) | undefined;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;
  try {
    await drawQr(canvas, 'logo', { size: 160, logo: 'logo.png' });
    expect(draws).toHaveLength(1);
    class FailingImage {
      crossOrigin = '';
      onload: (() => void) | undefined;
      onerror: (() => void) | undefined;
      set src(_value: string) { queueMicrotask(() => this.onerror?.()); }
    }
    globalThis.Image = FailingImage as unknown as typeof Image;
    await expect(drawQr(canvas, 'logo', { logo: 'bad.png' })).rejects.toThrow('could not be loaded');
  } finally {
    globalThis.Image = originalImage;
  }

  const canvasDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', { value: undefined, configurable: true });
  try {
    await expect(decodeQrImage(new Blob([]))).rejects.toThrow('requires a browser');
  } finally {
    if (canvasDescriptor) Object.defineProperty(globalThis, 'OffscreenCanvas', canvasDescriptor);
  }
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true });
  try {
    await expect(qrDataUrl('x')).rejects.toThrow('require a browser');
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete (globalThis as { document?: unknown }).document;
  }
});
