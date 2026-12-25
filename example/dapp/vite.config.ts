import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { pwaPlugin } from '../shared/pwa-vite.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  base: './',
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir: root,
  plugins: [pwaPlugin('dapp-connect-dapp')],
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: [root] },
  },
});
