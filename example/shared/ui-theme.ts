import { darkTheme, lightTheme, type SdkTheme } from '@dapp-connect/sdk';

/** Tacit-inspired paper/ink palette for the example PWA chrome and SDK modal. */
export const DEMO_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<circle cx="16" cy="16" r="16" fill="#0a0a0a"/>' +
  '<circle cx="16" cy="16" r="13" fill="none" stroke="#f4efe6" stroke-width="2.5"/>' +
  '<path d="M10.5 16h11" stroke="#f7931a" stroke-width="2.8" stroke-linecap="round"/>' +
  '<circle cx="10.5" cy="16" r="2.4" fill="#f7931a"/>' +
  '<circle cx="21.5" cy="16" r="2.4" fill="#f7931a"/>' +
  '<path d="M16 10.5v11" stroke="#f4efe6" stroke-width="1.8" stroke-dasharray="1.5 2.5" stroke-linecap="round"/>' +
  '</svg>';

export const DEMO_LOGO_URI = `data:image/svg+xml,${encodeURIComponent(DEMO_LOGO_SVG)}`;

export function demoTheme(mode: 'light' | 'dark'): SdkTheme {
  const palette = mode === 'dark'
    ? {
        accent: '#f7931a', accentForeground: '#1A1A1A',
        modalBackground: '#1F1C15', modalText: '#EDE5CF', modalTextSecondary: '#A39B85',
        modalBorder: '#8f8672', optionBackground: '#191711', optionBorder: '#8f8672',
        optionHover: '#2A261C', buttonBackground: '#f7931a', buttonText: '#1A1A1A',
        error: '#f08a6c', success: '#8fcf9a', overlay: 'rgba(10, 10, 10, .62)',
      }
    : {
        accent: '#c9740c', accentForeground: '#1A1A1A',
        modalBackground: '#F2EBD4', modalText: '#1A1A1A', modalTextSecondary: '#625C4F',
        modalBorder: '#8f846f', optionBackground: '#FAF6EA', optionBorder: '#8f846f',
        optionHover: '#E8E0CC', buttonBackground: '#f7931a', buttonText: '#1A1A1A',
        error: '#b8341d', success: '#0a7234', overlay: 'rgba(10, 10, 10, .52)',
      };
  const base = mode === 'dark' ? darkTheme() : lightTheme();
  return {
    ...base,
    colors: { ...base.colors, ...palette },
    radii: { modal: '12px', button: '7px', option: '8px', qr: '8px' },
    fonts: {
      body: "'Schibsted Grotesk', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
    shadows: {
      modal: '0 24px 70px -24px rgba(0,0,0,.65)',
      button: '0 2px 8px rgba(0,0,0,.12)',
      option: '0 1px 2px rgba(0,0,0,.08)',
    },
  };
}

export function isDarkTheme(): boolean {
  const value = document.documentElement.dataset.theme;
  if (value === 'dark') return true;
  if (value === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4l1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 019.5 4 8.5 8.5 0 1020 14.5z"/></svg>';

/** Render the icon-only theme control with an action-specific accessible label. */
export function renderThemeButton(button: HTMLButtonElement, dark: boolean): void {
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  button.innerHTML = dark ? SUN : MOON;
  button.setAttribute('aria-label', label);
  button.title = label;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.setAttribute('content', dark ? '#15130E' : '#E8E0CC');
  }
}
