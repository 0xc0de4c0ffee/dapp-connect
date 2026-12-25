import { fileURLToPath } from 'node:url';

const scripts = ['external-core.ts', 'external-sdk.ts'];
const failures: string[] = [];
const cwd = fileURLToPath(new URL('../..', import.meta.url));

for (const script of scripts) {
  const result = Bun.spawnSync(['bun', 'run', `tests/scripts/${script}`], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) failures.push(script);
}

if (failures.length) {
  console.error(`external: failed scripts: ${failures.join(', ')}`);
  process.exit(1);
}
