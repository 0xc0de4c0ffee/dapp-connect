import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('example pages load the shared stylesheet through the module graph', () => {
  for (const name of ['dapp', 'wallet']) {
    const html = readFileSync(new URL(`../../../example/${name}/index.html`, import.meta.url), 'utf8');
    const main = readFileSync(new URL(`../../../example/${name}/src/main.ts`, import.meta.url), 'utf8');
    expect(html, `${name} must not link a dev-404 stylesheet path`).not.toContain('shared/example.css');
    expect(main, `${name} must import the shared stylesheet`).toContain("import '../../shared/example.css';");
  }
});

test('example service workers are production-only', () => {
  const shell = readFileSync(new URL('../../../example/shared/shell.ts', import.meta.url), 'utf8');
  expect(shell).toContain('if (!import.meta.env.PROD)');
  expect(shell).toContain("navigator.serviceWorker.register('./sw.js', { scope: './' })");
  const plugin = readFileSync(new URL('../../../example/shared/pwa-vite.ts', import.meta.url), 'utf8');
  expect(plugin).toContain('self.registration.unregister()');
});

test('wallet derives its account from passkey PRF instead of generating demo keys', () => {
  const main = readFileSync(new URL('../../../example/wallet/src/main.ts', import.meta.url), 'utf8');
  expect(main).not.toContain('randomSecretKey');
  expect(main).toContain('registerPasskey');
  expect(main).toContain('loginPasskey');
  expect(main).toContain("import('../../shared/passkey-wallet.ts')".replace("import('", "from '").replace("')", "';"));
  const passkey = readFileSync(new URL('../../../example/shared/passkey-wallet.ts', import.meta.url), 'utf8');
  expect(passkey).not.toContain('privateKey');
});

test('example settings separate relays and trusted allowlist from runtime config', () => {
  for (const name of ['dapp', 'wallet']) {
    const html = readFileSync(new URL(`../../../example/${name}/index.html`, import.meta.url), 'utf8');
    for (const id of ['relay-status', 'relay-allowlist', 'config-summary', 'config', 'theme-value', 'disconnect']) {
      expect(html, `${name} missing #${id}`).toContain(`id="${id}"`);
    }
    expect(html).toContain('data-spa-view="settings"');
    const activity = html.slice(html.indexOf('data-spa-view="activity"'));
    const activityBlock = activity.slice(0, activity.indexOf('</section>', activity.indexOf('</section>') + 1));
    expect(activityBlock).not.toContain('relay-status');
  }
});

test('static site home links /dapp and /wallet with rendered docs', () => {
  const home = readFileSync(new URL('../../../site/index.html', import.meta.url), 'utf8');
  expect(home).toContain('href="./dapp/"');
  expect(home).toContain('href="./wallet/"');
  expect(home).toContain('href="./docs/DAPP-CONNECT/"');
  expect(home).toContain('https://github.com/0xc0de4c0ffee/dapp-connect');
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  expect(pkg.scripts['build:site']).toBe('bun run scripts/build-site.ts');
  const workflow = readFileSync(new URL('../../../.github/workflows/pages.yml', import.meta.url), 'utf8');
  expect(workflow).toContain('bun run build:site');
  expect(workflow).toContain('path: dist');
});
