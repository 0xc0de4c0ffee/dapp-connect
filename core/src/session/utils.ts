export const DEFAULT_TIMEOUT = 30_000;

export function intersect(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  const result = left.filter((relay) => rightSet.has(relay)).sort();
  if (!result.length) throw new Error('relay intersection is empty');
  return result;
}

export function sameRelays(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((relay) => right.includes(relay));
}
