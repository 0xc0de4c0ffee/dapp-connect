import encodeQR from 'qr';
import decodeQR from 'qr/decode.js';

export type QrErrorCorrection = 'low' | 'medium' | 'quartile' | 'high';

export interface QrOptions {
  /** Rendered canvas size in CSS pixels; defaults to 320. */
  size?: number;
  /** Quiet-zone width in modules; defaults to 4. */
  margin?: number;
  /** Error correction; logos always use `high`. */
  errorCorrection?: QrErrorCorrection;
  foreground?: string;
  background?: string;
  /** Image URL/data URI/Blob URL drawn in the center. */
  logo?: string;
  /** Logo width as a fraction of the QR canvas, 0.1–0.28. Default 0.2. */
  logoSize?: number;
  /** White padding around the logo as a fraction of logo size. Default 0.12. */
  logoPadding?: number;
  logoBackground?: string;
}

const DEFAULT_SIZE = 320;
const DEFAULT_MARGIN = 4;
const DEFAULT_LOGO_SIZE = 0.2;
const DEFAULT_LOGO_PADDING = 0.12;
const MAX_SIZE = 2_048;

function number(value: number | undefined, fallback: number, min: number, max: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isFinite(resolved) || resolved < min || resolved > max) throw new Error(`${label} is invalid`);
  return resolved;
}

function options(options: QrOptions): Required<Omit<QrOptions, 'logo' | 'logoBackground' | 'errorCorrection'>> & {
  logo?: string;
  logoBackground?: string;
  errorCorrection: QrErrorCorrection;
} {
  const logoSize = number(options.logoSize, DEFAULT_LOGO_SIZE, 0.1, 0.28, 'QR logo size');
  return {
    size: Math.round(number(options.size, DEFAULT_SIZE, 96, MAX_SIZE, 'QR size')),
    margin: Math.round(number(options.margin, DEFAULT_MARGIN, 1, 16, 'QR margin')),
    foreground: options.foreground ?? '#0f172a',
    background: options.background ?? '#ffffff',
    logoSize,
    logoPadding: number(options.logoPadding, DEFAULT_LOGO_PADDING, 0, 0.5, 'QR logo padding'),
    // A centered logo consumes modules; high ECC keeps the code scannable.
    errorCorrection: options.logo ? 'high' : options.errorCorrection ?? 'medium',
    ...(options.logo !== undefined ? { logo: options.logo } : {}),
    ...(options.logoBackground !== undefined ? { logoBackground: options.logoBackground } : {}),
  };
}

export function qrMatrix(text: string, settings: QrOptions = {}): boolean[][] {
  if (typeof text !== 'string' || !text) throw new Error('QR text is required');
  const value = options(settings);
  return encodeQR(text, 'raw', {
    ecc: value.errorCorrection,
    border: value.margin,
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('QR logo could not be loaded'));
    image.src = src;
  });
}

/** Draw a QR into a canvas, optionally with a centered logo and quiet zone. */
export async function drawQr(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  text: string,
  settings: QrOptions = {},
): Promise<void> {
  const value = options(settings);
  const matrix = qrMatrix(text, settings);
  const modules = matrix.length;
  if (!modules) throw new Error('QR matrix is empty');
  const scale = Math.max(1, Math.floor(value.size / modules));
  const pixels = modules * scale;
  canvas.width = pixels;
  canvas.height = pixels;
  const context = canvas.getContext('2d') as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('QR canvas context is unavailable');

  context.fillStyle = value.background;
  context.fillRect(0, 0, pixels, pixels);
  context.fillStyle = value.foreground;
  for (let row = 0; row < modules; row++) {
    for (let column = 0; column < modules; column++) {
      if (matrix[row]![column]) context.fillRect(column * scale, row * scale, scale, scale);
    }
  }

  if (!value.logo) return;
  const image = await loadImage(value.logo);
  const logoPixels = Math.max(1, Math.floor(pixels * value.logoSize));
  const padding = Math.max(1, Math.floor(logoPixels * value.logoPadding));
  const box = logoPixels + padding * 2;
  const start = Math.floor((pixels - box) / 2);
  context.fillStyle = value.logoBackground ?? '#ffffff';
  context.fillRect(start, start, box, box);
  context.drawImage(image, start + padding, start + padding, logoPixels, logoPixels);
}

/** Decode a QR image file/blob using the same `qr` package. */
export async function decodeQrImage(file: Blob): Promise<string> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('QR image scanning requires a browser');
  }
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d') as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('QR canvas context is unavailable');
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return decodeQR({ width: image.width, height: image.height, data: image.data });
}

/** Browser convenience wrapper for `<img src={qrDataUrl(...)}>`. */
export async function qrDataUrl(text: string, settings: QrOptions = {}): Promise<string> {
  if (typeof document === 'undefined') throw new Error('QR data URLs require a browser');
  const canvas = document.createElement('canvas');
  await drawQr(canvas, text, settings);
  return canvas.toDataURL('image/png');
}
