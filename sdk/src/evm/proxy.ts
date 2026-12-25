const ERC1967_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const UUPS_SLOT = '0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7';
const IMPLEMENTATION_SELECTOR = '0x5c60da1b';
const MASTER_COPY_SELECTOR = '0xa619486e';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WORD = /^0x([0-9a-fA-F]{64})$/;
const CLONE_PREFIX = '363d3d373d3d3d363d73';
const CLONE_SUFFIX = '5af43d82803e903d91602b57fd5bf3';

export interface ProxyReader {
  code(to: string): Promise<string>;
  call(to: string, data: string): Promise<string>;
  storage(to: string, slot: string): Promise<string>;
}

function addressWord(value: string): string | undefined {
  const match = WORD.exec(value);
  if (!match || match[1]!.slice(0, 24) !== '0'.repeat(24)) return undefined;
  const address = `0x${match[1]!.slice(24).toLowerCase()}`;
  return address === ZERO_ADDRESS ? undefined : address;
}

function cloneImplementation(code: string): string | undefined {
  const hex = code.toLowerCase();
  if (!/^0x[0-9a-f]{90}$/.test(hex)) return undefined;
  const raw = hex.slice(2);
  if (!raw.startsWith(CLONE_PREFIX) || !raw.endsWith(CLONE_SUFFIX)) return undefined;
  const start = CLONE_PREFIX.length;
  const address = `0x${raw.slice(start, start + 40)}`;
  return address === ZERO_ADDRESS ? undefined : address;
}

async function call(reader: ProxyReader, to: string, data: string): Promise<string | undefined> {
  try {
    return await reader.call(to, data);
  } catch {
    return undefined;
  }
}

async function storage(reader: ProxyReader, to: string, slot: string): Promise<string | undefined> {
  try {
    return await reader.storage(to, slot);
  } catch {
    return undefined;
  }
}

/**
 * Resolve common EVM proxies without owning an RPC connection. Applications
 * provide `eth_getCode`, `eth_call`, and `eth_getStorageAt` through the reader.
 */
export async function resolveProxy(
  target: string,
  reader: ProxyReader,
  options: { maxHops?: number } = {},
): Promise<{ kind: 'erc1967' | 'uups' | 'erc1167' | 'implementation' | 'masterCopy'; implementation: string; hops: number } | undefined> {
  if (!ADDRESS.test(target)) return undefined;
  const maxHops = options.maxHops ?? 8;
  if (!Number.isInteger(maxHops) || maxHops < 0) throw new RangeError('maxHops must be a non-negative integer');

  const seen = new Set<string>([target.toLowerCase()]);
  let current = target.toLowerCase();
  let resolved: {
    kind: 'erc1967' | 'uups' | 'erc1167' | 'implementation' | 'masterCopy';
    implementation: string;
    hops: number;
  } | undefined;
  for (let hops = 1; hops <= maxHops; hops++) {
    let kind: 'erc1967' | 'uups' | 'erc1167' | 'implementation' | 'masterCopy';
    const erc1967 = await storage(reader, current, ERC1967_SLOT);
    let implementation = erc1967 === undefined ? undefined : addressWord(erc1967);
    kind = 'erc1967';
    if (!implementation) {
      const uups = await storage(reader, current, UUPS_SLOT);
      implementation = uups === undefined ? undefined : addressWord(uups);
      kind = 'uups';
    }
    if (!implementation) {
      let code: string | undefined;
      try {
        code = await reader.code(current);
      } catch {
        code = undefined;
      }
      implementation = code === undefined ? undefined : cloneImplementation(code);
      kind = 'erc1167';
    }
    if (!implementation) {
      const result = await call(reader, current, IMPLEMENTATION_SELECTOR);
      implementation = result === undefined ? undefined : addressWord(result);
      kind = 'implementation';
    }
    if (!implementation) {
      const result = await call(reader, current, MASTER_COPY_SELECTOR);
      implementation = result === undefined ? undefined : addressWord(result);
      kind = 'masterCopy';
    }
    if (!implementation) return resolved;
    if (seen.has(implementation)) return undefined;
    seen.add(implementation);
    resolved = { kind, implementation, hops };
    if (hops === maxHops) return resolved;
    current = implementation;
  }
  return resolved;
}
