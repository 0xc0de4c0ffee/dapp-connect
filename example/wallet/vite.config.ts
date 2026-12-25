import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { inlineStylesheet, pwaPlugin } from '../shared/pwa-vite.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sharedCss = fileURLToPath(new URL('../shared/example.css', import.meta.url));

export default defineConfig({
  base: './',
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir: root,
  plugins: [inlineStylesheet(sharedCss), pwaPlugin('dapp-connect-wallet')],
  server: {
    port: 5174,
    strictPort: true,
    fs: { allow: [root] },
  },
});
