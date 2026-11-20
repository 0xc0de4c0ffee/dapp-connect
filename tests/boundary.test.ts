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
    'common', 'ercx', 'index.ts',
  ]);
  expect(readdirSync('core/src/common').sort()).toEqual([
    'contracts.ts', 'debug.ts', 'dedupe.ts', 'evm.ts', 'pool.ts', 'relay-info.ts',
    'relay-scope.ts', 'shared.ts', 'util.ts',
  ]);

  const core = JSON.parse(read('core/package.json'));
  expect(Object.keys(core.exports).sort()).toEqual([
    '.', './ercx', './pool', './relay-info', './shared',
  ]);
  expect(core.files).toEqual(['src']);
  expect(Object.keys(core.dependencies).sort()).toEqual([
    '@noble/hashes', 'nostr-tools',
  ]);

  expect([...new Bun.Glob('core/src/**/*.test.ts').scanSync()]).toEqual([]);
  expect([...new Bun.Glob('core/src/**/README.md').scanSync()]).toEqual([]);
  expect([...new Bun.Glob('sdk/src/**/*.test.ts').scanSync()]).toEqual([]);

  const coreIndex = read('core/src/index.ts');
  expect(coreIndex).toContain("'./ercx/index.ts'");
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

  for (const file of readdirSync('core/src/ercx')) {
    if (!file.endsWith('.ts')) continue;
    const source = read(`core/src/ercx/${file}`);
    expect(source).not.toContain('../walletconnect/');
    expect(source).not.toContain("dapp-connect/sdk");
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
