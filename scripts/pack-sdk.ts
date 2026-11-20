import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const temporary = join(root, '.tmp');
await mkdir(temporary, { recursive: true });
const work = await mkdtemp(join(temporary, 'sdk-pack-'));
const install = join(work, 'node_modules');

function run(command: string, args: string[]): string {
  const result = Bun.spawnSync([command, ...args], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

async function tarball(directory: string): Promise<string> {
  return join(directory, (await readdir(directory)).find((name) => name.endsWith('.tgz'))!);
}

async function buildEntries(label: string, packageDir: string): Promise<number> {
  const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as {
    exports: Record<string, string>;
  };
  for (const [name, target] of Object.entries(pkg.exports)) {
    const entry = target.replace(/^\.\//, '');
    const out = join(work, 'out', label, name.replaceAll('/', '-').replace(/^\.$/, 'root'));
    run('bun', ['build', join(packageDir, entry), '--outdir', out, '--target', 'browser']);
  }
  return Object.keys(pkg.exports).length;
}

try {
  const corePack = join(work, 'core');
  const sdkPack = join(work, 'sdk');
  await mkdir(corePack, { recursive: true });
  await mkdir(sdkPack, { recursive: true });
  run('npm', ['pack', join(root, 'core'), '--pack-destination', corePack]);
  run('npm', ['pack', join(root, 'sdk'), '--pack-destination', sdkPack]);

  await mkdir(join(install, '@ipldx'), { recursive: true });
  await mkdir(join(install, 'ipldx'));
  await mkdir(join(install, '@ipldx/sdk'));
  run('tar', ['-xzf', await tarball(corePack), '-C', join(install, 'ipldx'), '--strip-components=1']);
  run('tar', ['-xzf', await tarball(sdkPack), '-C', join(install, '@ipldx/sdk'), '--strip-components=1']);
  if (existsSync(join(install, 'ipldx/sdk')) || existsSync(join(install, 'ipldx/core'))) {
    throw new Error('core package must not include another workspace package');
  }
  if (existsSync(join(install, '@ipldx/sdk/src/common')) ||
      existsSync(join(install, 'ipldx/src/nostrconnect')) ||
      existsSync(join(install, 'ipldx/src/walletconnect'))) {
    throw new Error('packed packages must not include each other’s sources');
  }

  // Packed packages do not carry node_modules. Resolve their declared
  // dependencies from the workspace, where Bun may hoist to the root or keep
  // them under an individual workspace's node_modules.
  const dependencyRoots = [
    join(root, 'node_modules'),
    join(root, 'sdk', 'node_modules'),
    join(root, 'core', 'node_modules'),
  ];
  const dependencies = new Set<string>();
  for (const packageJson of [join(root, 'core/package.json'), join(root, 'sdk/package.json')]) {
    const manifest = JSON.parse(await readFile(packageJson, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    for (const name of Object.keys(manifest.dependencies ?? {})) dependencies.add(name);
  }
  for (const dependency of dependencies) {
    // Workspace packages are already extracted above.
    if (dependency === 'ipldx' || dependency === '@ipldx/sdk') continue;
    const target = dependencyRoots
      .map((base) => join(base, dependency))
      .find((candidate) => existsSync(candidate));
    if (target === undefined) {
      throw new Error(`packed dependency is not installed: ${dependency}`);
    }
    const link = join(install, dependency);
    await mkdir(join(link, '..'), { recursive: true });
    await symlink(target, link, 'dir');
  }

  for (const packageDir of [join(install, 'ipldx'), join(install, '@ipldx/sdk')]) {
    const manifest = await readFile(join(packageDir, 'package.json'), 'utf8');
    if (manifest.includes('workspace:')) {
      throw new Error(`packed package contains an unpublished workspace spec: ${packageDir}`);
    }
  }

  const coreEntries = await buildEntries('core', join(install, 'ipldx'));
  const sdkEntries = await buildEntries('sdk', join(install, '@ipldx/sdk'));
  console.log(
    `sdk pack: ${coreEntries} core + ${sdkEntries} SDK entrypoints build from tarballs`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
