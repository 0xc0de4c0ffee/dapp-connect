import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8');

test('SDK UI stays independent from connectors, catalog, evm, and state', () => {
  const modal = read('src/ui/modal.ts');
  expect(modal).not.toContain("../connectors/");
  expect(modal).not.toContain("../catalog/");
  expect(modal).not.toContain("../evm/");
  expect(modal).not.toContain("../state/");
  expect(modal).not.toContain("dapp-connect/");
  expect(modal).toContain("from '../contracts.ts'");
  expect(modal).toContain("from './qr.ts'");
  expect(modal).toContain("from './theme.ts'");

  const connectors = read('src/connectors/nostr.ts');
  expect(connectors).not.toContain('../ui/');
  expect(connectors).not.toContain('../state/');
});

test('SDK public entry is the only barrel', () => {
  const index = read('src/index.ts');
  for (const path of [
    "./contracts.ts",
    "./capabilities/index.ts",
    "./connectors/index.ts",
    "./ui/index.ts",
    "./evm/index.ts",
    "./state/index.ts",
    "./catalog/index.ts",
    "./relays.ts",
    "./ipld/index.ts",
    "./identity.ts",
    "./ens.ts",
  ]) expect(index).toContain(path);
  expect(read('src/contracts.ts')).not.toContain("dapp-connect/");
  expect(read('src/contracts.ts')).not.toContain("../evm/");
  expect(read('src/catalog/dapps.ts')).toContain('export interface DappInfo');
  expect(read('src/catalog/dapps.ts')).not.toContain('../evm/');
  expect(read('src/catalog/dapps.ts')).not.toContain('dapp-connect/');
  expect(read('src/connectors/walletconnect.ts')).toContain('export interface WalletConnectAdapter');
});

test('SDK source is package-contained', () => {
  const pkg = JSON.parse(read('package.json'));
  expect(Object.keys(pkg.dependencies).sort()).toEqual([
    '@ipld/dag-cbor', '@noble/ciphers', '@noble/curves', '@noble/hashes',
    '@scure/base', 'cborg', 'dapp-connect', 'multiformats', 'nostr-tools',
    'qr', 'viem',
  ]);
  expect(pkg.files).toEqual(['src']);
  expect(Object.keys(pkg.exports).sort()).toEqual([
    '.', './capabilities', './catalog', './connectors', './ens', './evm',
    './identity', './ipld', './manifest', './nostrconnect', './relays',
    './state', './ui', './walletconnect',
  ]);
  for (const file of [...new Bun.Glob('src/**/*.ts').scanSync()]) {
    const source = read(file);
    expect(source).not.toMatch(/from '(?:\.\.\/)+src\//);
    expect(source).not.toMatch(/from '(?:\.\.\/)+sdk\/src\//);
  }
});
