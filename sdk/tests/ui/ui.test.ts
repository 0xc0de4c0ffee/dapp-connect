import { describe, expect, test } from 'bun:test';
import { createTheme, cssVariables, darkTheme, qrMatrix } from '@dapp-connect/sdk';

describe('SDK theme and QR', () => {
  test('merges brand overrides and emits CSS variables', () => {
    const theme = darkTheme({ colors: { accent: '#ff6600' }, radii: { modal: '8px' } });
    expect(theme.mode).toBe('dark');
    expect(theme.colors.accent).toBe('#ff6600');
    expect(theme.radii.modal).toBe('8px');
    expect(cssVariables(theme)['--oc-accent']).toBe('#ff6600');
    expect(createTheme('light').colors.modalBackground).toBe('#ffffff');
  });

  test('renders a square matrix and rejects an unsafe logo size', () => {
    const matrix = qrMatrix('nostrconnect://example', { margin: 4, size: 320 });
    expect(matrix.length).toBeGreaterThan(20);
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    expect(() => qrMatrix('x', { logoSize: 0.9 })).toThrow('logo size');
  });
});
