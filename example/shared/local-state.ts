/** Local browser state metrics and time formatting shared by both examples. */

export interface LocalStorageStats {
  keys: number;
  bytes: number;
}

export function localStorageStats(
  storage: Pick<Storage, 'length' | 'key' | 'getItem'> = localStorage,
): LocalStorageStats {
  let keys = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key === null) continue;
    keys++;
    const value = storage.getItem(key) ?? '';
    bytes += encoder.encode(key).length + encoder.encode(value).length;
  }
  return { keys, bytes };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatLocalTime(at: number = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date(at));
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  } catch {
    return 'local';
  }
}
