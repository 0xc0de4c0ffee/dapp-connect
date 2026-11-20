import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

interface PackageManifest {
  name: string;
  exports: Record<string, string>;
}

async function checkEntrypoints(manifestPath: string): Promise<void> {
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackageManifest;
  for (const subpath of Object.keys(pkg.exports)) {
    const specifier = subpath === '.' ? pkg.name : `${pkg.name}/${subpath.slice(2)}`;
    const module = await import(specifier) as Record<string, unknown>;
    expect(Object.keys(module).length, specifier).toBeGreaterThan(0);
  }
}

test('core package entrypoints import independently', async () => {
  await checkEntrypoints('core/package.json');
});

test('SDK package entrypoints import independently', async () => {
  await checkEntrypoints('sdk/package.json');
});

test('core root exposes only Dapp Connect and shared transport', async () => {
  const core = await import('dapp-connect');
  for (const name of ['DebugRecorder', 'RelayPool', 'ErcXSession']) {
    expect(core[name as keyof typeof core], name).toBeDefined();
  }
  for (const name of ['NostrConnection', 'NostrConnectPeer', 'WalletConnectSession', 'parseWcUri']) {
    expect(name in core, name).toBe(false);
  }
});
