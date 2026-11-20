export {};

/**
 * Start both local relays and both Vite demos together.
 * Ctrl-C stops every child process.
 */
const commands = [
  ['bun', 'run', 'relay'],
  ['bun', 'run', 'relay:wc'],
  ['bun', 'run', 'dev:dapp'],
  ['bun', 'run', 'dev:wallet'],
] as const;

const children = commands.map((cmd) => Bun.spawn({
  cmd: [...cmd],
  stdout: 'inherit',
  stderr: 'inherit',
  env: process.env,
}));

let stopping = false;

function stop(code = 0): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try { child.kill(); } catch { /* already exited */ }
  }
  setTimeout(() => process.exit(code), 50);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const results = await Promise.all(children.map((child) => child.exited));
const failed = results.find((code) => code !== 0);
stop(failed ?? 0);
