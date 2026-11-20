import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { RELAY_PROTOCOL, WC_HEX_32, WC_METHOD } from './constants.ts';
import { keyBytes } from './crypto.ts';

export interface WcRelay { protocol: string; data?: string }
export interface WcPairing {
  topic: string;
  version: 2;
  symKey: string;
  relay: WcRelay;
  methods: string[][];
  expiryTimestamp?: number;
}

function single(params: URLSearchParams, name: string): string | undefined {
  const values = params.getAll(name);
  if (values.length > 1) throw new Error(`WalletConnect URI has duplicate ${name}`);
  return values[0] ?? undefined;
}

function parseMethods(value: string | undefined): string[][] {
  if (!value) throw new Error('WalletConnect methods are required');
  const groups = value.match(/\[[A-Za-z0-9_,.-]+\]/g);
  if (!groups || groups.join(',') !== value) throw new Error('WalletConnect methods are invalid');
  return groups.map((group) => {
    const methods = group.slice(1, -1).split(',');
    if (methods.some((method) => !WC_METHOD.test(method))) {
      throw new Error('WalletConnect methods are invalid');
    }
    return methods;
  });
}

export function parseWcUri(uri: string): WcPairing {
  if (uri.length > 4_096) throw new Error('WalletConnect URI is too large');
  const match = /^wc:([0-9a-f]{64})@2\?([^\s]+)$/.exec(uri);
  if (!match) throw new Error('WalletConnect v2 URI is invalid');
  const params = new URLSearchParams(match[2]);
  const symKey = single(params, 'symKey');
  const protocol = single(params, 'relay-protocol');
  if (!symKey || !WC_HEX_32.test(symKey) || !protocol || !RELAY_PROTOCOL.test(protocol)) {
    throw new Error('WalletConnect URI parameters are invalid');
  }
  const relayData = single(params, 'relay-data');
  const expiry = single(params, 'expiryTimestamp');
  const expiryTimestamp = expiry === undefined ? undefined : Number(expiry);
  if (expiryTimestamp !== undefined && (!Number.isSafeInteger(expiryTimestamp) || expiryTimestamp < 0)) {
    throw new Error('WalletConnect expiry is invalid');
  }
  return {
    topic: match[1]!, version: 2, symKey,
    relay: { protocol, ...(relayData ? { data: relayData } : {}) },
    methods: parseMethods(single(params, 'methods')),
    ...(expiryTimestamp !== undefined ? { expiryTimestamp } : {}),
  };
}

export function formatWcUri(options: {
  topic?: string;
  symKey?: string;
  relay?: WcRelay;
  methods?: string[][];
  expiryTimestamp?: number;
} = {}): string {
  const pairing: WcPairing = {
    topic: options.topic ?? bytesToHex(randomBytes(32)), version: 2,
    symKey: options.symKey ?? bytesToHex(randomBytes(32)),
    relay: options.relay ?? { protocol: 'irn' },
    methods: options.methods ?? [['wc_sessionPropose']],
    ...(options.expiryTimestamp !== undefined ? { expiryTimestamp: options.expiryTimestamp } : {}),
  };
  keyBytes(pairing.topic);
  keyBytes(pairing.symKey);
  const params = new URLSearchParams({
    symKey: pairing.symKey,
    methods: pairing.methods.map((group) => `[${group.join(',')}]`).join(','),
    'relay-protocol': pairing.relay.protocol,
  });
  if (pairing.relay.data) params.set('relay-data', pairing.relay.data);
  if (pairing.expiryTimestamp !== undefined) params.set('expiryTimestamp', String(pairing.expiryTimestamp));
  const uri = `wc:${pairing.topic}@2?${params}`;
  parseWcUri(uri);
  return uri;
}

export function isWcPairingExpired(pairing: WcPairing, now = Math.floor(Date.now() / 1_000)): boolean {
  return pairing.expiryTimestamp !== undefined && pairing.expiryTimestamp <= now;
}
