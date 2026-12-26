import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('example pages inline the shared stylesheet in the head before scripts', () => {
  for (const name of ['dapp', 'wallet']) {
    const html = readFileSync(new URL(`../../../example/${name}/index.html`, import.meta.url), 'utf8');
    const main = readFileSync(new URL(`../../../example/${name}/src/main.ts`, import.meta.url), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head, `${name} must set critical page colors before CSS loads`).toContain('background: #E8E0CC');
    expect(main).not.toContain("import '../../shared/example.css';");
    const vite = readFileSync(new URL(`../../../example/${name}/vite.config.ts`, import.meta.url), 'utf8');
    expect(vite).toContain('inlineStylesheet(sharedCss)');
  }
  const plugin = readFileSync(new URL('../../../example/shared/pwa-vite.ts', import.meta.url), 'utf8');
  expect(plugin).toContain("data-source=\"shared/example.css\"");
  expect(plugin).toContain("order: 'pre'");
});

test('example pages expose shared detail and approval surfaces', () => {
  for (const name of ['dapp', 'wallet']) {
    const html = readFileSync(new URL(`../../../example/${name}/index.html`, import.meta.url), 'utf8');
    for (const id of ['ercx-direction', 'session-envelope', 'local-transport-key', 'peer-transport-key', 'session-relays']) {
      expect(html, `${name} missing #${id}`).toContain(`id="${id}"`);
    }
  }
  const wallet = readFileSync(new URL('../../../example/wallet/index.html', import.meta.url), 'utf8');
  expect(wallet).toContain('id="approval-meta"');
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
    for (const id of [
      'relay-status', 'relay-allowlist', 'config-summary', 'config', 'theme-value', 'disconnect',
      'relay-input', 'unknown-relay-policy', 'allow-localhost', 'relay-save', 'relay-reset',
      'relay-settings-status', 'theme-settings', 'notification-status', 'notification-toggle',
    ]) {
      expect(html, `${name} missing #${id}`).toContain(`id="${id}"`);
    }
    expect(html).toContain('<link rel="preload" as="font"');
    expect(html).toContain('font-display: swap;');
    expect(html.indexOf('id="update-bar"')).toBeLessThan(html.indexOf('<header class="topbar">'));
    for (const id of ['reference-stats', 'settings-time', 'storage-usage']) {
      expect(html, `${name} missing #${id}`).toContain(`id="${id}"`);
    }
    expect(html).toContain('data-spa-target="protocol">Reference</a>');
    expect(html).toContain('Specifications &amp; links');
    expect(html).toContain('footer-grid');
    expect(html).toContain('data-spa-view="settings"');
    const overview = html.slice(html.indexOf('data-spa-view="overview"'), html.indexOf('data-spa-view="protocol"'));
    expect(overview).toContain('id="logs"');
    expect(overview).not.toContain('relay-status');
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
  const buildSite = readFileSync(new URL('../../../scripts/build-site.ts', import.meta.url), 'utf8');
  expect(buildSite).toContain('<header class="site-header">');
  expect(buildSite).toContain('rel="preload" as="font"');
  expect(buildSite).toContain("'_redirects'");
  expect(buildSite).toContain("'404.html'");
});
