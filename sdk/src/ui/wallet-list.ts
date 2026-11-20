import type { Wallet, WalletGroup } from '../contracts.ts';

/** Group UI entries without adding connection logic. */
export function group(groupName: string, wallets: Wallet[]): WalletGroup[] {
  if (!wallets.length) throw new Error('At least one wallet is required');
  return [{ groupName, wallets }];
}
