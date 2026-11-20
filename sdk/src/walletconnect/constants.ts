export const WC_HEX_32 = /^[0-9a-f]{64}$/;
export const WC_METHOD = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
export const RELAY_PROTOCOL = /^[A-Za-z0-9._-]{1,32}$/;
export const MAX_WC_MESSAGE_BYTES = 1_048_576;

export const WC_METHODS = {
  propose: 'wc_sessionPropose',
  settle: 'wc_sessionSettle',
  request: 'wc_sessionRequest',
  event: 'wc_sessionEvent',
  update: 'wc_sessionUpdate',
  extend: 'wc_sessionExtend',
  delete: 'wc_sessionDelete',
  ping: 'wc_sessionPing',
} as const;
export type WcMethod = keyof typeof WC_METHODS;

/**
 * Deterministic keys for localhost/CI WalletConnect flows only. Never use
 * these on a public relay or with real accounts.
 */
export const LOCAL_WC_DAPP_KEY_PAIR = Object.freeze({
  privateKey: '11'.repeat(32),
  publicKey: '7b4e909bbe7ffe44c465a220037d608ee35897d31ef972f07f74892cb0f73f13',
});
export const LOCAL_WC_WALLET_KEY_PAIR = Object.freeze({
  privateKey: '22'.repeat(32),
  publicKey: '0faa684ed28867b97f4a6a2dee5df8ce974e76b7018e3f22a1c4cf2678570f20',
});
