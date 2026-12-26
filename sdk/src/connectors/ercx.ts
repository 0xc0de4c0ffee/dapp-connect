import { parseConnectorUri, type PqSuite } from 'dapp-connect/ercx';
import type { Wallet, Connector } from '../contracts.ts';
import type { ErcXEndpoint } from '../evm/ercx.ts';
import type { WalletOption } from './base.ts';

type ErcXEndpointSource = ErcXEndpoint | (() => ErcXEndpoint);

export interface ErcXConnectorOption extends WalletOption {
  authority: string;
  scheme?: 'dapp' | 'whisper';
  chainId?: number;
  origin?: string;
  methods?: string[];
  manifest?: string;
  envelope?: 'nip59' | 'nip44';
  retention?: number;
  pq?: PqSuite[];
  pqDigest?: string;
  pqk?: string;
}

/** Display-only view of a `connect=v1` invitation. It grants nothing. */
export interface ErcXDisclosure {
  scheme: 'dapp' | 'whisper';
  authority: string;
  chainId: number;
  origin?: string;
  relays: string[];
  role: string;
  direction: 'initiator' | 'responder';
  methods: string[];
  manifest?: string;
  envelope: 'nip59' | 'nip44';
  retention?: number;
  expiry?: number;
  pubkey?: string;
  pq?: PqSuite[];
  pqDigest?: string;
  pqk?: string;
}

export function ercxDisclosure(
  uri: string,
  direction: ErcXDisclosure['direction'],
): ErcXDisclosure {
  const parsed = parseConnectorUri(uri);
  return {
    scheme: parsed.scheme,
    authority: parsed.authority,
    chainId: parsed.chainId,
    ...(parsed.origin === undefined ? {} : { origin: parsed.origin }),
    relays: [...parsed.relays],
    role: parsed.role,
    direction,
    methods: [...(parsed.methods ?? [])],
    ...(parsed.manifest === undefined ? {} : { manifest: parsed.manifest }),
    envelope: parsed.envelope,
    ...(parsed.retention === undefined ? {} : { retention: parsed.retention }),
    ...(parsed.expiry === undefined ? {} : { expiry: parsed.expiry }),
    ...(parsed.pubkey === undefined ? {} : { pubkey: parsed.pubkey }),
    ...(parsed.pq === undefined ? {} : { pq: [...parsed.pq] }),
    ...(parsed.pqDigest === undefined ? {} : { pqDigest: parsed.pqDigest }),
    ...(parsed.pqk === undefined ? {} : { pqk: parsed.pqk }),
  };
}

function resolveEndpoint(source: ErcXEndpointSource): ErcXEndpoint {
  return typeof source === 'function' ? source() : source;
}

interface EntryDefaults {
  id: string;
  name: string;
  description: string;
  iconBackground: string;
  input: Wallet['input'];
}

/** Build the presentation-only wallet entry; each entry supplies its connector. */
function entry(options: WalletOption, defaults: EntryDefaults): Omit<Wallet, 'createConnector'> {
  return {
    id: options.id ?? defaults.id,
    name: options.name ?? defaults.name,
    description: options.description ?? defaults.description,
    iconBackground: options.iconBackground ?? defaults.iconBackground,
    ...(options.iconUrl !== undefined ? { iconUrl: options.iconUrl } : {}),
    kind: 'ercx',
    input: defaults.input,
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
  };
}

function inviteOptions(options: ErcXConnectorOption) {
  return {
    authority: options.authority,
    ...(options.scheme === undefined ? {} : { scheme: options.scheme }),
    ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.methods === undefined ? {} : { methods: options.methods }),
    ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
    ...(options.envelope === undefined ? {} : { envelope: options.envelope }),
    ...(options.retention === undefined ? {} : { retention: options.retention }),
    ...(options.pq === undefined ? {} : { pq: [...options.pq] }),
    ...(options.pqk === undefined ? {} : { pqk: options.pqk }),
  };
}

/** QR invitation flow: create the invitation, then wait for the responder. */
function inviteConnector(
  source: ErcXEndpointSource,
  options: ErcXConnectorOption,
): Connector {
  const endpoint = resolveEndpoint(source);
  let invite: string | undefined;
  return {
    async prepare() {
      invite = await endpoint.createInvite(inviteOptions(options));
      return { kind: 'qr' as const, uri: invite };
    },
    async connect(input?: unknown) {
      if (!invite) {
        throw new Error('ERC-X initiator must prepare an invitation first');
      }
      if (typeof input === 'string' && input && input !== invite) {
        throw new Error('ERC-X invitation does not match the prepared invitation');
      }
      return await endpoint.waitForSession();
    },
    async disconnect() { await endpoint.close(); },
  };
}

/** Paste flow: accept a peer-created `connect=v1` invitation. */
function acceptConnector(source: ErcXEndpointSource): Connector {
  const endpoint = resolveEndpoint(source);
  return {
    prepare: async () => ({ kind: 'paste' as const }),
    connect: async (input?: unknown) => {
      if (typeof input !== 'string' || !input) throw new Error('ERC-X invitation is required');
      return await endpoint.accept(input);
    },
    disconnect: async () => { await endpoint.close(); },
  };
}

/** Dapp-side ERC-X entry. The QR carries a `connect=v1` invitation. */
export function ercx(source: ErcXEndpointSource, options: ErcXConnectorOption): Wallet {
  return {
    ...entry(options, {
      id: 'ercx',
      name: 'ERC-X',
      description: 'Pair directly over Nostr relays',
      iconBackground: '#2563eb',
      input: 'qr',
    }),
    createConnector: () => inviteConnector(source, options),
  };
}

/** Dapp-side ERC-X entry that accepts a wallet-created `connect=v1` invitation. */
export function ercxAccept(source: ErcXEndpointSource, options: WalletOption = {}): Wallet {
  return {
    ...entry(options, {
      id: 'ercx-accept',
      name: 'ERC-X link',
      description: 'Paste a wallet-created connect=v1 invitation',
      iconBackground: '#2563eb',
      input: 'paste',
    }),
    createConnector: () => acceptConnector(source),
  };
}

/** Wallet-side ERC-X entry accepting a prepared `dapp://` or `whisper://` link. */
export function ercxWallet(source: ErcXEndpointSource, options: WalletOption = {}): Wallet {
  return {
    ...entry(options, {
      id: 'ercx-wallet',
      name: 'ERC-X',
      description: 'Paste a connect=v1 invitation',
      iconBackground: '#0f172a',
      input: 'paste',
    }),
    createConnector: () => acceptConnector(source),
  };
}

/** Wallet-side ERC-X entry that creates the `connect=v1` invitation for a dapp. */
export function ercxWalletInvite(source: ErcXEndpointSource, options: ErcXConnectorOption): Wallet {
  return {
    ...entry(options, {
      id: 'ercx-wallet-invite',
      name: 'ERC-X invite',
      description: 'Create a connect=v1 invitation for a dapp',
      iconBackground: '#0f172a',
      input: 'qr',
    }),
    createConnector: () => inviteConnector(source, options),
  };
}
