const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const CAIP10_ADDRESS = /^[-.%a-zA-Z0-9]{1,128}$/;

/** WalletConnect-owned CAIP session identifiers. DappConnect uses EIP-155 hex. */
export function parseCaip2(chainId: string): { namespace: string; reference: string } {
  if (!CAIP2.test(chainId)) throw new Error('CAIP-2 chain ID is invalid');
  const [namespace, reference] = chainId.split(':');
  return { namespace: namespace!, reference: reference! };
}

export function parseCaip10(accountId: string): { chainId: string; address: string } {
  const separator = accountId.lastIndexOf(':');
  if (separator < 0) throw new Error('CAIP-10 account ID is invalid');
  const chainId = accountId.slice(0, separator);
  const address = accountId.slice(separator + 1);
  parseCaip2(chainId);
  if (!CAIP10_ADDRESS.test(address)) throw new Error('CAIP-10 account ID is invalid');
  return { chainId, address };
}
