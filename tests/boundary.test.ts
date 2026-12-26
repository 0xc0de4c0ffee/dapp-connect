import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8');

test('layout: independent core and SDK workspace packages', () => {
  const root = JSON.parse(read('package.json'));
  expect(root.private).toBe(true);
  expect(root.workspaces).toEqual(['core', 'sdk']);
  expect(root.devDependencies['dapp-connect']).toBe('workspace:*');
  expect(root.devDependencies['@dapp-connect/sdk']).toBe('workspace:*');

  expect(readdirSync('core').filter((name) => name !== 'node_modules').sort()).toEqual([
    'package.json', 'src', 'tests', 'tsconfig.json',
  ]);
  expect(readdirSync('core/src').sort()).toEqual([
    'common', 'ercx.ts', 'errors.ts', 'index.ts', 'methods', 'profiles.ts', 'rpc.ts', 'session', 'transport', 'wire',
  ]);
  expect(readdirSync('core/src/common').sort()).toEqual([
    'contracts.ts', 'debug.ts', 'dedupe.ts', 'evm.ts', 'pool.ts', 'relay-info.ts',
    'relay-subscription.ts', 'shared.ts', 'util.ts',
  ]);

  const core = JSON.parse(read('core/package.json'));
  expect(Object.keys(core.exports).sort()).toEqual([
    '.', './ercx', './pool', './relay-info', './relay-subscription', './shared',
  ]);
  expect(core.files).toEqual(['src']);
  expect(Object.keys(core.dependencies).sort()).toEqual([
    '@noble/ciphers', '@noble/hashes', '@noble/post-quantum', 'nostr-tools',
  ]);

  expect([...new Bun.Glob('core/src/**/*.test.ts').scanSync()]).toEqual([]);
  expect([...new Bun.Glob('core/src/**/README.md').scanSync()]).toEqual([]);
  expect([...new Bun.Glob('sdk/src/**/*.test.ts').scanSync()]).toEqual([]);

  const coreIndex = read('core/src/index.ts');
  expect(coreIndex).toContain("'./ercx.ts'");
  expect(coreIndex).not.toContain('nostrconnect');
  expect(coreIndex).not.toContain('walletconnect');
  expect(coreIndex).not.toContain('./openconnect');
});

test('core and SDK entrypoints stay one-way', () => {
  const contracts = read('core/src/common/contracts.ts');
  expect(contracts).toContain('export interface Requester');
  const codec = read('core/src/common/evm.ts');
  expect(codec).toContain('export function parseEvmRequest');

  for (const file of readdirSync('sdk/src/nostrconnect')) {
    if (!file.endsWith('.ts')) continue;
    const source = read(`sdk/src/nostrconnect/${file}`);
    expect(source).not.toContain('../walletconnect/');
  }

  for (const dir of ['wire', 'transport', 'session', 'methods']) {
    for (const file of new Bun.Glob(`core/src/${dir}/**/*.ts`).scanSync()) {
      const source = read(file);
      expect(source).not.toContain('../walletconnect/');
      expect(source).not.toContain('dapp-connect/sdk');
    }
  }
  // Lower core layers stay independent of transport/session/method policy.
  for (const file of new Bun.Glob('core/src/common/**/*.ts').scanSync()) {
    const source = read(file);
    for (const dir of ['wire/', 'transport/', 'session/', 'methods/']) {
      expect(source, `${file} must not import ${dir}`).not.toContain(`'../${dir}`);
    }
  }
  for (const file of new Bun.Glob('core/src/wire/**/*.ts').scanSync()) {
    const source = read(file);
    for (const dir of ['transport/', 'session/', 'methods/']) {
      expect(source, `${file} must not import ${dir}`).not.toContain(`'../${dir}`);
    }
  }
  // SDK manifest stays independent of protocol/UI/ENS modules.
  for (const file of new Bun.Glob('sdk/src/manifest/**/*.ts').scanSync()) {
    const source = read(file);
    for (const dir of ['evm/', 'nostrconnect/', 'walletconnect/', 'ui/', 'connectors/', 'capabilities/']) {
      expect(source, `${file} must not import ${dir}`).not.toContain(`'../${dir}`);
    }
    expect(source).not.toContain("from '@dapp-connect/sdk/ens");
  }
  for (const file of ['core/src/ercx.ts', 'core/src/rpc.ts', 'core/src/profiles.ts', 'core/src/errors.ts']) {
    expect(read(file)).not.toContain('dapp-connect/sdk');
  }

  for (const file of readdirSync('sdk/src/walletconnect')) {
    if (!file.endsWith('.ts')) continue;
    const source = read(`sdk/src/walletconnect/${file}`);
    expect(source).not.toContain('../nostrconnect/');
  }

  const pool = read('core/src/common/pool.ts');
  expect(pool).toContain("from 'nostr-tools/pool'");
  expect(pool).not.toContain('../nostrconnect');

  const sdk = JSON.parse(read('sdk/package.json'));
  expect(sdk.files).toEqual(['src']);
  expect(sdk.dependencies['dapp-connect']).toBe('0.0.0');
  expect(Object.keys(sdk.exports)).toContain('./nostrconnect');
  expect(Object.keys(sdk.exports)).toContain('./walletconnect');

  for (const file of [...new Bun.Glob('sdk/src/**/*.ts').scanSync()]) {
    const source = read(file);
    expect(source).not.toMatch(/from '(?:\.\.\/)+core\/src\//);
    expect(source).not.toMatch(/from '(?:\.\.\/)+sdk\/src\//);
  }
  for (const file of [...new Bun.Glob('sdk/src/evm/**/*.ts').scanSync()]) {
    expect(read(file)).not.toContain('walletconnect');
  }

  const dapp = read('sdk/src/evm/dapp.ts');
  const wallet = read('sdk/src/evm/wallet.ts');
  expect(dapp).toContain("'@dapp-connect/sdk/nostrconnect'");
  expect(dapp).toContain("'dapp-connect/shared'");
  expect(dapp).not.toContain('remote-signer');
  expect(wallet).toContain("'@dapp-connect/sdk/nostrconnect'");
  expect(wallet).toContain("'dapp-connect/shared'");
  expect(wallet).not.toContain("'dapp-connect/nostrconnect'");

  for (const file of ['sign', 'msg', 'sats']) {
    expect(read(`sdk/src/capabilities/${file}.ts`)).toContain("'dapp-connect/shared'");
  }
  const identity = read('sdk/src/identity.ts');
  expect(identity).toContain("from 'nostr-tools/nip05'");
  expect(identity).not.toContain('fetch(');
  expect(identity).not.toContain('useFetchImplementation');
});

test('demos import only declared package entrypoints', () => {
  const sdkExports = Object.keys(JSON.parse(read('sdk/package.json')).exports);
  const declared = (pkg: string, subpath: string, exports: string[]) => {
    if (subpath === '.') return true;
    return exports.includes(`./${subpath.replace(/^\//, '')}`);
  };
  for (const file of new Bun.Glob('example/**/*.ts').scanSync()) {
    if (file.includes('/dist/')) continue;
    const source = read(file);
    expect(source).not.toMatch(/from 'dapp-connect(?:\/|')/);
    for (const match of source.matchAll(/from '(@dapp-connect\/sdk(?:\/[^']+)?)'/g)) {
      const specifier = match[1]!;
      const subpath = specifier.slice('@dapp-connect/sdk'.length) || '.';
      expect(declared('sdk', subpath, sdkExports), `${file}: ${specifier}`).toBe(true);
    }
    expect(source).not.toMatch(/from '(?:\.\.\/)+(?:core|sdk)\/src\//);
  }
});

test('library diagnostics stay explicit and production-silent', () => {
  for (const root of ['core/src', 'sdk/src']) {
    for (const file of [...new Bun.Glob(`${root}/**/*.ts`).scanSync()]) {
      const source = read(file);
      expect(source).not.toMatch(/\bconsole\.(?:debug|info|log|warn|error)\s*\(/);
      expect(source).not.toContain('process.env');
      expect(source).not.toContain('import.meta.env');
    }
  }
  const debug = read('core/src/common/debug.ts');
  expect(debug).toContain('export type DebugHandler');
  expect(debug).toContain('export class DebugRecorder');
});
