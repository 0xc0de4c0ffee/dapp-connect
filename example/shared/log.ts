/** Shared example log: bounded structured history persisted locally with timestamps. */

import type { SettingsStore } from './relay-settings.ts';

export type LogKind = 'info' | 'ok' | 'warn' | 'error' | 'request';

export interface DemoLogger {
  append(message: string, kind?: LogKind): void;
  log(message: string, kind?: LogKind): void;
  clear(): void;
  entries(): readonly string[];
  lastActivityAt(): number | undefined;
}

export interface DemoLoggerOptions {
  logs: HTMLElement;
  status?: HTMLElement | null;
  requestState: HTMLElement;
  clear?: HTMLElement | null;
  count?: HTMLElement | null;
  limit?: number;
  store?: SettingsStore;
  storageKey?: string;
}

interface StoredLogEntry {
  line: string;
  kind: LogKind;
  at: number;
}

const KINDS = new Set<LogKind>(['info', 'ok', 'warn', 'error', 'request']);
const STORAGE_KEY = 'activity-log';

function classify(message: string): LogKind {
  if (/\b(?:fail(?:ed|ure)?|error|unavailable|rejected|denied|invalid|unexpected|mismatch)\b/i.test(message)) {
    return 'error';
  }
  if (/^(?:personal_sign|eth_|wallet_|evm_)/i.test(message.trim())) return 'request';
  if (/\b(?:connected|succeeded|paired|ready|active|approved|copied|stored)\b/i.test(message)) return 'ok';
  if (/\b(?:warning|caution|warning:|resolved to|no account)\b/i.test(message)) return 'warn';
  return 'info';
}

const KIND_LABEL: Record<LogKind, string> = {
  info: 'INFO', ok: 'OK', warn: 'WARN', error: 'ERR', request: 'RPC',
};

function validStored(value: unknown, limit: number): StoredLogEntry[] {
  if (!Array.isArray(value)) return [];
  const out: StoredLogEntry[] = [];
  for (const raw of value.slice(-limit)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.line !== 'string' || typeof entry.at !== 'number' ||
        !Number.isFinite(entry.at) || typeof entry.kind !== 'string' ||
        !KINDS.has(entry.kind as LogKind)) continue;
    out.push({
      line: entry.line.slice(0, 2_000),
      kind: entry.kind as LogKind,
      at: entry.at,
    });
  }
  return out;
}

export function createDemoLogger(options: DemoLoggerOptions): DemoLogger {
  const limit = Math.max(20, Math.min(options.limit ?? 300, 1_000));
  const storageKey = options.storageKey ?? STORAGE_KEY;
  let history: StoredLogEntry[] = options.store
    ? validStored(options.store.get<unknown>(storageKey, []), limit)
    : [];

  const persist = (): void => {
    options.store?.set(storageKey, history);
  };

  const render = (): void => {
    options.logs.replaceChildren();
    for (const entry of history) {
      const row = document.createElement('div');
      row.className = `log-line log-${entry.kind}`;
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = new Date(entry.at).toLocaleTimeString([], {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
      time.title = new Date(entry.at).toLocaleString();
      const kind = document.createElement('span');
      kind.className = 'log-kind';
      kind.textContent = KIND_LABEL[entry.kind];
      const message = document.createElement('span');
      message.className = 'log-message';
      message.textContent = entry.line;
      row.append(time, kind, message);
      options.logs.append(row);
    }
    options.logs.scrollTop = options.logs.scrollHeight;
    if (options.count) options.count.textContent = `${history.length} ${history.length === 1 ? 'entry' : 'entries'}`;
  };

  const append = (message: string, explicit?: LogKind): void => {
    const kind = explicit ?? classify(message);
    history = [...history.slice(-(limit - 1)), {
      line: message.replace(/\n/g, ' '),
      kind,
      at: Date.now(),
    }];
    persist();
    render();
  };
  const log = (message: string, explicit?: LogKind): void => {
    if (options.status) options.status.textContent = message;
    options.requestState.textContent = message.split('\n')[0]!.slice(0, 34) || 'Updated';
    append(message, explicit);
  };
  const clear = (): void => {
    history = [];
    persist();
    render();
  };
  options.clear?.addEventListener('click', clear);
  render();
  return {
    append,
    log,
    clear,
    entries: () => history.map((entry) => entry.line),
    lastActivityAt: () => history.at(-1)?.at,
  };
}
