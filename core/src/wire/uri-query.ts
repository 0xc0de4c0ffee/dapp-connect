/** Connector URI query parsing and singleton lookup. */

export const URI_PARAMETERS = new Set([
  'connect', 'role', 'secret', 'expiry', 'envelope', 'retention',
  'relays', 'pubkey', 'origin', 'methods', 'manifest', 'pq', 'pqk',
]);

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { throw new Error('URI encoding is invalid'); }
}

export function parseQuery(input: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!input) return result;
  for (const part of input.split('&')) {
    if (!part) throw new Error('URI query is invalid');
    const index = part.indexOf('=');
    const name = decode(index < 0 ? part : part.slice(0, index));
    const value = decode(index < 0 ? '' : part.slice(index + 1));
    if (!name || !value) throw new Error('URI query is invalid');
    const values = result.get(name) ?? [];
    values.push(value);
    result.set(name, values);
  }
  return result;
}

export function singleton(values: Map<string, string[]>, name: string): string | undefined {
  const list = values.get(name);
  if (!list) return undefined;
  if (list.length !== 1) throw new Error(`URI has duplicate ${name}`);
  return list[0];
}
