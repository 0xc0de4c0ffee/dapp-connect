import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

const template = readFileSync(new URL('./sw.template.js', import.meta.url), 'utf8');

// Development never registers a worker; this cleanup script retires old dev caches.
function devCleanupWorker(name: string): string {
  const prefix = JSON.stringify(`${name}-`);
  return `self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const prefix = ${prefix}
  const keys = await caches.keys()
  await Promise.all(keys.filter((key) => key.startsWith(prefix)).map((key) => caches.delete(key)))
  await self.registration.unregister()
})()))
`;
}

function serviceWorker(name: string, version: string, assets: string[]): string {
  return template
    .replace('__CACHE_NAME__', `${name}-${version}`)
    .replace('__CACHE_PREFIX__', `${name}-`)
    .replace('__ASSETS__', JSON.stringify(assets));
}

function walkFiles(directory: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory).sort()) {
    const target = join(directory, entry);
    if (statSync(target).isDirectory()) files.push(...walkFiles(target, `${prefix}${entry}/`));
    else if (!entry.startsWith('sw.')) files.push(`${prefix}${entry}`);
  }
  return files;
}

function builtAssets(directory: string): string[] {
  return ['./', ...walkFiles(directory).map((file) => `./${file}`)];
}

function digestDirectory(directory: string): string {
  const hash = createHash('sha256');
  for (const file of walkFiles(directory)) hash.update(readFileSync(join(directory, file)));
  return hash.digest('hex').slice(0, 12);
}


/** Inline the shared stylesheet in the document head for first paint in dev and build. */
export function inlineStylesheet(target: string): Plugin {
  const cssPath = resolve(target);
  return {
    name: 'dapp-connect-inline-style',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const css = readFileSync(cssPath, 'utf8');
        return html.replace(
          '</head>',
          `<style data-source="shared/example.css">\n${css}\n</style>\n  </head>`,
        );
      },
    },
    handleHotUpdate({ file, server }) {
      if (resolve(file) === cssPath) {
        server.ws.send({ type: 'full-reload' });
        return [];
      }
      return undefined;
    },
  };
}

/** Relative-path production PWA worker with a hash-versioned cache; dev retires workers. */
export function pwaPlugin(cacheName: string): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'dapp-connect-pwa',
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== '/sw.js') return next();
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(devCleanupWorker(cacheName));
      });
    },
    closeBundle() {
      const directory = resolve(root, outDir);
      const assets = builtAssets(directory);
      writeFileSync(join(directory, 'sw.js'), serviceWorker(cacheName, digestDirectory(directory), assets));
    },
  };
}
