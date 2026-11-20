/**
 * Theme tokens for the SDK's connect button, wallet list, and QR panel.
 * The shape follows RainbowKit's theme model but is intentionally smaller and
 * framework-agnostic: every token can be emitted as a CSS custom property.
 */
export type ThemeMode = 'light' | 'dark';

export interface ThemeOverrides {
  mode?: ThemeMode;
  colors?: Partial<SdkTheme['colors']>;
  radii?: Partial<SdkTheme['radii']>;
  fonts?: Partial<SdkTheme['fonts']>;
  shadows?: Partial<SdkTheme['shadows']>;
  blurs?: Partial<SdkTheme['blurs']>;
}

export interface SdkTheme {
  mode: ThemeMode;
  colors: {
    accent: string;
    accentForeground: string;
    modalBackground: string;
    modalText: string;
    modalTextSecondary: string;
    modalBorder: string;
    optionBackground: string;
    optionBorder: string;
    optionHover: string;
    buttonBackground: string;
    buttonText: string;
    error: string;
    success: string;
    overlay: string;
  };
  radii: {
    modal: string;
    button: string;
    option: string;
    qr: string;
  };
  fonts: {
    body: string;
    mono: string;
  };
  shadows: {
    modal: string;
    button: string;
    option: string;
  };
  blurs: {
    overlay: string;
  };
}

const SHARED = {
  radii: { modal: '24px', button: '12px', option: '14px', qr: '18px' },
  fonts: {
    body: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  shadows: {
    modal: '0 24px 80px rgba(0, 0, 0, 0.28)',
    button: '0 2px 8px rgba(0, 0, 0, 0.12)',
    option: '0 1px 2px rgba(0, 0, 0, 0.08)',
  },
  blurs: { overlay: '8px' },
} as const;

export function lightTheme(overrides: ThemeOverrides = {}): SdkTheme {
  return mergeTheme({
    mode: 'light',
    colors: {
      accent: '#2563eb',
      accentForeground: '#ffffff',
      modalBackground: '#ffffff',
      modalText: '#0f172a',
      modalTextSecondary: '#475569',
      modalBorder: '#e2e8f0',
      optionBackground: '#ffffff',
      optionBorder: '#e2e8f0',
      optionHover: '#f1f5f9',
      buttonBackground: '#0f172a',
      buttonText: '#ffffff',
      error: '#dc2626',
      success: '#16a34a',
      overlay: 'rgba(15, 23, 42, 0.32)',
    },
    ...SHARED,
  }, overrides);
}

export function darkTheme(overrides: ThemeOverrides = {}): SdkTheme {
  return mergeTheme({
    mode: 'dark',
    colors: {
      accent: '#60a5fa',
      accentForeground: '#0b1120',
      modalBackground: '#111827',
      modalText: '#f8fafc',
      modalTextSecondary: '#94a3b8',
      modalBorder: '#1f2937',
      optionBackground: '#0f172a',
      optionBorder: '#1f2937',
      optionHover: '#172033',
      buttonBackground: '#f8fafc',
      buttonText: '#0f172a',
      error: '#f87171',
      success: '#4ade80',
      overlay: 'rgba(2, 6, 23, 0.64)',
    },
    ...SHARED,
  }, overrides);
}

export function createTheme(mode: ThemeMode, overrides: ThemeOverrides = {}): SdkTheme {
  return mode === 'dark' ? darkTheme(overrides) : lightTheme(overrides);
}

/** Merge shallow sections so callers can override only brand colors or radii. */
export function mergeTheme(base: SdkTheme, overrides: ThemeOverrides): SdkTheme {
  return {
    mode: overrides.mode ?? base.mode,
    colors: { ...base.colors, ...overrides.colors },
    radii: { ...base.radii, ...overrides.radii },
    fonts: { ...base.fonts, ...overrides.fonts },
    shadows: { ...base.shadows, ...overrides.shadows },
    blurs: { ...base.blurs, ...overrides.blurs },
  };
}

/** CSS custom properties consumed by a host-rendered modal or web component. */
export function cssVariables(theme: SdkTheme): Record<`--oc-${string}`, string> {
  const values: Record<`--oc-${string}`, string> = {
    '--oc-mode': theme.mode,
    '--oc-accent': theme.colors.accent,
    '--oc-accent-foreground': theme.colors.accentForeground,
    '--oc-modal-background': theme.colors.modalBackground,
    '--oc-modal-text': theme.colors.modalText,
    '--oc-modal-text-secondary': theme.colors.modalTextSecondary,
    '--oc-modal-border': theme.colors.modalBorder,
    '--oc-option-background': theme.colors.optionBackground,
    '--oc-option-border': theme.colors.optionBorder,
    '--oc-option-hover': theme.colors.optionHover,
    '--oc-button-background': theme.colors.buttonBackground,
    '--oc-button-text': theme.colors.buttonText,
    '--oc-error': theme.colors.error,
    '--oc-success': theme.colors.success,
    '--oc-overlay': theme.colors.overlay,
    '--oc-radius-modal': theme.radii.modal,
    '--oc-radius-button': theme.radii.button,
    '--oc-radius-option': theme.radii.option,
    '--oc-radius-qr': theme.radii.qr,
    '--oc-font-body': theme.fonts.body,
    '--oc-font-mono': theme.fonts.mono,
    '--oc-shadow-modal': theme.shadows.modal,
    '--oc-shadow-button': theme.shadows.button,
    '--oc-shadow-option': theme.shadows.option,
    '--oc-blur-overlay': theme.blurs.overlay,
  };
  return values;
}
