export {};

import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Start both local relays and both Vite demos together.
 * Output is mirrored to `logs/<name>.log` for development preview.
 * Ctrl-C stops every child process.
 */
const root = join(import.meta.dir, '..');
const logs = join(root, 'logs');
mkdirSync(logs, { recursive: true });

const commands = [
  ['relay', ['bun', 'run', 'relay']],
  ['relay-wc', ['bun', 'run', 'relay:wc']],
  ['dapp', ['bun', 'run', 'dev:dapp']],
  ['wallet', ['bun', 'run', 'dev:wallet']],
] as const;

type Writable = { write(chunk: Uint8Array): unknown };

async function forward(
  stream: ReadableStream<Uint8Array> | undefined,
  output: Writable,
  file: Writable,
): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!value) continue;
      output.write(value);
      file.write(value);
    }
  } finally {
    reader.releaseLock();
  }
}

const children = commands.map(([name, cmd]) => {
  const file = createWriteStream(join(logs, `${name}.log`), { flags: 'w' });
  const child = Bun.spawn({
    cmd: [...cmd],
    stdout: 'pipe',
    stderr: 'pipe',
    env: process.env,
  });
  const streams = Promise.all([
    forward(child.stdout, process.stdout, file),
    forward(child.stderr, process.stderr, file),
  ]).finally(() => file.end());
  return { child, streams };
});

let stopping = false;

function stop(code = 0): void {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    try { child.kill(); } catch { /* already exited */ }
  }
  setTimeout(() => process.exit(code), 50);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const results = await Promise.all(children.map(({ child }) => child.exited));
await Promise.all(children.map(({ streams }) => streams));
const failed = results.find((code) => code !== 0);
stop(failed ?? 0);
