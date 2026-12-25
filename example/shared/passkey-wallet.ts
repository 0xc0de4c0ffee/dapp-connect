import { sha256 } from '@noble/hashes/sha2.js';
import { DemoEvmAccount } from './evm-account.ts';

/** WebAuthn PRF input; constant so recovery does not depend on the label. */
export const PASSKEY_PRF_SALT = sha256(new TextEncoder().encode('eth-prf-v1'));
export const PASSKEY_STORAGE_KEY = 'pairwise-example-wallet:passkeys';

export interface SavedPasskey {
  credentialId: string;
  address?: string;
}

export interface PasskeyOptions {
  rpId?: string;
  credentials?: Pick<CredentialsContainer, 'create' | 'get'>;
}

export interface PasskeyRegistration {
  credentialId: string;
  address: string | null;
  prfEnabled: boolean;
  account?: DemoEvmAccount;
}

export interface PasskeyLogin {
  credentialId: string;
  address: string;
  account: DemoEvmAccount;
}

type PrfExtension = {
  enabled?: boolean;
  results?: { first?: ArrayBuffer };
  resultsByCredential?: Record<string, { first?: ArrayBuffer }>;
};

function bytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return value instanceof Uint8Array
    ? value
    : ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
}

function toBase64Url(value: ArrayBuffer | ArrayBufferView): string {
  let binary = '';
  for (const byte of bytes(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
  return out;
}

function environment(options: PasskeyOptions): {
  rpId: string;
  credentials: Pick<CredentialsContainer, 'create' | 'get'>;
} {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    throw new Error('Passkeys require HTTPS or localhost');
  }
  const rpId = options.rpId ?? (typeof location === 'undefined' ? '' : location.hostname);
  const credentials = options.credentials ??
    (typeof navigator === 'undefined' ? undefined : navigator.credentials);
  if (!rpId || !credentials) throw new Error('WebAuthn is not supported');
  return { rpId, credentials };
}

function userIdFromLabel(label: string): Uint8Array {
  return sha256(new TextEncoder().encode(label)).slice(0, 16);
}

function prfResults(credential: PublicKeyCredential, credentialId?: string): PrfExtension {
  const prf = (credential.getClientExtensionResults() as { prf?: PrfExtension }).prf ?? {};
  return prf;
}

function firstResult(prf: PrfExtension, credentialId?: string): ArrayBuffer | undefined {
  return prf.results?.first ??
    (credentialId ? prf.resultsByCredential?.[credentialId]?.first : undefined) ??
    Object.values(prf.resultsByCredential ?? {})[0]?.first;
}

function accountFromPrf(result: ArrayBuffer): { address: string; account: DemoEvmAccount } {
  const prfBytes = new Uint8Array(result);
  try {
    const account = new DemoEvmAccount(prfBytes);
    return { address: account.address, account };
  } finally {
    prfBytes.fill(0);
  }
}

export async function registerPasskey(
  label: string,
  options: PasskeyOptions = {},
): Promise<PasskeyRegistration> {
  const name = label.trim();
  if (!name || name.length > 64) throw new Error('Passkey label is invalid');
  const { rpId, credentials } = environment(options);
  const publicKey = {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rp: { name: 'PasskeyWallet', id: rpId },
    user: { id: userIdFromLabel(name), name, displayName: name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'required',
      userVerification: 'required',
    },
    timeout: 60_000,
    attestation: 'none',
    extensions: { prf: { eval: { first: PASSKEY_PRF_SALT } } },
  } as unknown as PublicKeyCredentialCreationOptions;
  const credential = await credentials.create({ publicKey }) as PublicKeyCredential | null;
  if (!credential) throw new Error('Passkey creation cancelled');
  const credentialId = toBase64Url(credential.rawId);
  const prf = prfResults(credential);
  const result = firstResult(prf);
  if (!result) {
    return { credentialId, address: null, prfEnabled: Boolean(prf.enabled) };
  }
  const { address, account } = accountFromPrf(result);
  return { credentialId, address, prfEnabled: true, account };
}

export async function loginPasskey(
  options: PasskeyOptions & { label?: string; credentialId?: string } = {},
): Promise<PasskeyLogin> {
  const { rpId, credentials } = environment(options);
  const savedId = options.credentialId;
  const extensions = savedId
    ? { prf: { evalByCredential: { [savedId]: { first: PASSKEY_PRF_SALT } } } }
    : { prf: { eval: { first: PASSKEY_PRF_SALT } } };
  const publicKey = {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId,
    userVerification: 'required',
    timeout: 60_000,
    allowCredentials: savedId
      ? [{ type: 'public-key', id: fromBase64Url(savedId), transports: ['internal'] }]
      : [],
    extensions,
  } as unknown as PublicKeyCredentialRequestOptions;
  const credential = await credentials.get({
    publicKey,
    mediation: 'optional',
  } as CredentialRequestOptions) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey selected');
  const credentialId = toBase64Url(credential.rawId);
  const prf = prfResults(credential);
  const result = firstResult(prf, savedId ?? credentialId);
  if (!result) throw new Error('PRF result not returned');
  const { address, account } = accountFromPrf(result);
  return { credentialId, address, account };
}

export function loadPasskeys(
  storage: Pick<Storage, 'getItem'> = localStorage,
): Record<string, SavedPasskey> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(PASSKEY_STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, SavedPasskey> = {};
    for (const [label, value] of Object.entries(parsed)) {
      if (Object.keys(out).length >= 64) break;
      if (!label || label.length > 64 || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      if (typeof record.credentialId !== 'string' || !record.credentialId ||
          record.credentialId.length > 1_024) continue;
      if (record.address !== undefined &&
          (typeof record.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(record.address))) continue;
      out[label] = {
        credentialId: record.credentialId,
        ...(typeof record.address === 'string' ? { address: record.address } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function savePasskey(
  label: string,
  entry: SavedPasskey,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): void {
  const name = label.trim();
  if (!name || name.length > 64) throw new Error('Passkey label is invalid');
  if (!entry.credentialId || entry.credentialId.length > 1_024) throw new Error('Passkey entry is invalid');
  if (entry.address !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(entry.address)) {
    throw new Error('Passkey entry is invalid');
  }
  const passkeys = loadPasskeys(storage);
  passkeys[name] = {
    credentialId: entry.credentialId,
    ...(entry.address === undefined ? {} : { address: entry.address }),
  };
  storage.setItem(PASSKEY_STORAGE_KEY, JSON.stringify(passkeys));
}
