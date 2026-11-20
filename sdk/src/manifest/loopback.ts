/**
 * Loopback hostname rule matching ERC-X (`localhost`, `.localhost`,
 * `127.0.0.0/8`, `::1`, or `[::1]`).
 */
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') ||
      host === '[::1]' || host === '::1') {
    return true;
  }
  return /^127(?:\.\d{1,3}){3}$/.test(host) &&
    host.split('.').every((part) => Number(part) <= 255);
}
