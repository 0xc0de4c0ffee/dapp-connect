import { decodeArgs } from './abi-codec.ts';

export interface Eip712DomainReader {
  call(to: string, data: string): Promise<string>;
}

export interface Eip712Domain {
  fields: number;
  name?: string;
  version?: string;
  chainId?: bigint;
  verifyingContract?: string;
  salt?: string;
  extensions: bigint[];
}

const EIP712_DOMAIN_SELECTOR = '0x84b0196e';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = `0x${'00'.repeat(20)}`;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;
const RETURN_TYPES = ['bytes1', 'string', 'string', 'uint256', 'address', 'bytes32', 'uint256[]'] as const;

/** Read and strictly validate an ERC-5267 EIP-712 domain. */
export async function readEip712Domain(
  target: string,
  reader: Eip712DomainReader,
): Promise<Eip712Domain> {
  if (!ADDRESS.test(target)) throw new Error('EIP-712 domain target must be an EVM address');

  const result = await reader.call(target, EIP712_DOMAIN_SELECTOR);
  let decoded: unknown[];
  try {
    decoded = decodeArgs(RETURN_TYPES, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`ERC-5267 eip712Domain() result is invalid: ${message}`);
  }

  const [fieldBytes, name, version, chainId, verifyingContract, salt, extensions] = decoded;
  if (typeof fieldBytes !== 'string' || !/^0x[0-9a-f]{2}$/.test(fieldBytes) ||
      typeof name !== 'string' || typeof version !== 'string' || typeof chainId !== 'bigint' ||
      typeof verifyingContract !== 'string' || typeof salt !== 'string' || !Array.isArray(extensions) ||
      extensions.some((extension) => typeof extension !== 'bigint')) {
    throw new Error('ERC-5267 eip712Domain() result has invalid field types');
  }

  const fields = Number.parseInt(fieldBytes.slice(2), 16);
  if ((fields & ~0x1f) !== 0) throw new Error('ERC-5267 field bitmap contains unknown bits');
  if ((fields & 0x01) === 0 && name !== '') throw new Error('ERC-5267 absent name must be empty');
  if ((fields & 0x02) === 0 && version !== '') throw new Error('ERC-5267 absent version must be empty');
  if ((fields & 0x04) === 0 && chainId !== 0n) throw new Error('ERC-5267 absent chainId must be zero');
  if ((fields & 0x08) === 0 && verifyingContract !== ZERO_ADDRESS) {
    throw new Error('ERC-5267 absent verifyingContract must be the zero address');
  }
  if ((fields & 0x10) === 0 && salt !== ZERO_BYTES32) throw new Error('ERC-5267 absent salt must be zero');

  return {
    fields,
    ...((fields & 0x01) !== 0 ? { name } : {}),
    ...((fields & 0x02) !== 0 ? { version } : {}),
    ...((fields & 0x04) !== 0 ? { chainId } : {}),
    ...((fields & 0x08) !== 0 ? { verifyingContract } : {}),
    ...((fields & 0x10) !== 0 ? { salt } : {}),
    extensions: extensions as bigint[],
  };
}
