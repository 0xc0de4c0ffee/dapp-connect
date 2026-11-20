/** Shared demo log surface: bounded history plus a one-line status summary. */

export interface DemoLogger {
  append(message: string): void;
  log(message: string): void;
}

export interface DemoLoggerOptions {
  logs: HTMLElement;
  status?: HTMLElement | null;
  requestState: HTMLElement;
}

export function createDemoLogger(options: DemoLoggerOptions): DemoLogger {
  let history: string[] = [];
  const append = (message: string): void => {
    const line = `[${new Date().toLocaleTimeString()}] ${message}`;
    history = [...history.slice(-199), line];
    options.logs.textContent = history.join('\n');
    options.logs.scrollTop = options.logs.scrollHeight;
  };
  const log = (message: string): void => {
    if (options.status) options.status.textContent = message;
    options.requestState.textContent = message.split('\n')[0]!.slice(0, 34) || 'Updated';
    append(message.replace(/\n/g, ' '));
  };
  return { append, log };
}
