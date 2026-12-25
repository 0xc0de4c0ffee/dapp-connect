import { parseEvmRequest } from 'dapp-connect/shared';
import { parseCaip2, parseCaip10, parseEvmCaip2 } from './caip.ts';
import { WC_HEX_32 } from './constants.ts';
import type {
  WcJsonRpcFailure,
  WcJsonRpcSuccess,
  WcSessionRequestParams,
} from './rpc.ts';
import { x25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { keyBytes, type WcKeyPair } from './crypto.ts';
import type { WcRelay } from './uri.ts';
import type {
  WcEventParams,
  WcMetadata,
  WcProposalNamespaces,
  WcProposalParams,
  WcReason,
  WcSessionNamespaces,
} from './session-types.ts';

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} is invalid`);
  return value as Record<string, unknown>;
}

export function text(value: unknown, label: string, max = 2_048, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value) || value.length > max) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

export function hex32(value: unknown, label: string): string {
  if (typeof value !== 'string' || !WC_HEX_32.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

export function stringList(value: unknown, label: string, maxItems = 64, maxLength = 128): string[] {
  if (!Array.isArray(value) || value.length > maxItems ||
      value.some((item) => typeof item !== 'string' || !item || item.length > maxLength)) {
    throw new Error(`${label} is invalid`);
  }
  return value as string[];
}

export function rpcId(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error('Session request ID is invalid');
  return value as number;
}

export function assertExpiry(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= nowSeconds()) throw new Error('Session expiry is invalid');
  return value as number;
}

export function assertRelay(value: unknown): void {
  const relay = record(value, 'Session relay');
  text(relay.protocol, 'Session relay protocol', 64);
  if (relay.data !== undefined) text(relay.data, 'Session relay data', 2_048, true);
}

export function sameRelay(left: WcRelay, right: WcRelay): boolean {
  return left.protocol === right.protocol && left.data === right.data;
}

export function assertMetadata(value: unknown): WcMetadata {
  const metadata = record(value, 'Session metadata');
  text(metadata.name, 'Session metadata name');
  text(metadata.description, 'Session metadata description', 2_048, true);
  const url = new URL(text(metadata.url, 'Session metadata url'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Session metadata url must be http(s)');
  }
  const icons = stringList(metadata.icons, 'Session metadata icons', 16);
  icons.forEach((icon) => {
    const parsed = new URL(icon);
    if (!['http:', 'https:'].includes(parsed.protocol) && !icon.startsWith('data:image/')) {
      throw new Error('Session metadata icon must be http(s) or data:image');
    }
  });
  return value as WcMetadata;
}

export function assertParticipant(value: unknown): void {
  const participant = record(value, 'Session participant');
  hex32(participant.publicKey, 'Session participant public key');
  assertMetadata(participant.metadata);
}

function namespaceKey(key: string): { namespace: string; chainId?: string } {
  if (!key.includes(':')) return { namespace: parseCaip2(`${key}:0`).namespace };
  const chainId = key;
  return { namespace: parseCaip2(chainId).namespace, chainId };
}

export function assertProposalNamespaces(value: unknown): void {
  const namespaces = record(value, 'Proposal namespaces');
  for (const [key, raw] of Object.entries(namespaces)) {
    const scope = record(raw, `Proposal namespace ${key}`);
    const { namespace, chainId } = namespaceKey(key);
    if (scope.chains !== undefined &&
        stringList(scope.chains, `Chains for ${key}`, 16, 41).some((chain) =>
          parseCaip2(chain).namespace !== namespace ||
          (chainId !== undefined && chain !== chainId))) {
      throw new Error(`Chain does not match namespace ${key}`);
    }
    stringList(scope.methods, `Methods for ${key}`);
    stringList(scope.events, `Events for ${key}`);
  }
}

export function assertSessionNamespaces(value: unknown): WcSessionNamespaces {
  const namespaces = record(value, 'Session namespaces');
  for (const [key, raw] of Object.entries(namespaces)) {
    const scope = record(raw, `Session namespace ${key}`);
    const { namespace, chainId } = namespaceKey(key);
    const accounts = stringList(scope.accounts, `Accounts for ${key}`, 64, 160);
    if (!accounts.length) throw new Error('Session accounts must not be empty');
    for (const account of accounts) {
      const parsedChain = parseCaip10(account).chainId;
      if (parsedChain.split(':')[0] !== namespace ||
          (chainId !== undefined && parsedChain !== chainId)) {
        throw new Error(`Account does not match namespace ${key}`);
      }
    }
    if (scope.chains !== undefined &&
        stringList(scope.chains, `Chains for ${key}`, 16, 41).some((chain) =>
          parseCaip2(chain).namespace !== namespace ||
          (chainId !== undefined && chain !== chainId))) {
      throw new Error(`Chain does not match namespace ${key}`);
    }
    stringList(scope.methods, `Methods for ${key}`);
    stringList(scope.events, `Events for ${key}`);
  }
  return namespaces as WcSessionNamespaces;
}

export function sessionChains(namespaces: WcSessionNamespaces): string[] {
  return [...new Set(Object.values(namespaces).flatMap((scope) =>
    scope.chains ?? scope.accounts.map((account) => parseCaip10(account).chainId)))].sort();
}

export function sessionAccounts(namespaces: WcSessionNamespaces, chainId?: string): string[] {
  const accounts = Object.values(namespaces).flatMap((scope) => scope.accounts);
  return [...new Set(chainId ? accounts.filter((account) => parseCaip10(account).chainId === chainId) : accounts)].sort();
}

export function assertNamespaceUpdate(previous: WcSessionNamespaces, next: unknown): WcSessionNamespaces {
  const validated = assertSessionNamespaces(next);
  for (const [key, before] of Object.entries(previous)) {
    const after = validated[key];
    if (!after ||
        before.accounts.some((account) => !after.accounts.includes(account)) ||
        before.methods.some((method) => !after.methods.includes(method)) ||
        before.events.some((event) => !after.events.includes(event)) ||
        (before.chains ?? []).some((chain) => !(after.chains ?? []).includes(chain))) {
      throw new Error('Session updates must append namespaces');
    }
  }
  return validated;
}

export function assertApproved(required: WcProposalNamespaces, approved: WcSessionNamespaces): WcSessionNamespaces {
  const validated = assertSessionNamespaces(approved);
  const chains = sessionChains(validated);
  for (const [key, requested] of Object.entries(required)) {
    const scope = validated[key];
    if (!scope) throw new Error(`Missing approved namespace: ${key}`);
    if (requested.methods.some((method) => !scope.methods.includes(method)) ||
        requested.events.some((event) => !scope.events.includes(event))) {
      throw new Error(`Approved namespace does not satisfy ${key}`);
    }
    let requestedChains: string[] = [];
    if (requested.chains) requestedChains = requested.chains;
    else {
      try { parseCaip2(key); requestedChains = [key]; } catch { /* Namespace-only requests have no chain list. */ }
    }
    if (requestedChains.some((chain) => !chains.includes(chain) || !sessionAccounts(validated, chain).length)) {
      throw new Error(`Approved accounts do not satisfy ${key}`);
    }
  }
  return validated;
}

export function assertProposal(value: unknown): void {
  const params = record(value, 'Session proposal');
  if (!Array.isArray(params.relays) || !params.relays.length || params.relays.length > 8) {
    throw new Error('Session proposal relays are invalid');
  }
  params.relays.forEach(assertRelay);
  assertParticipant(params.proposer);
  assertProposalNamespaces(params.requiredNamespaces);
  if (params.optionalNamespaces !== undefined) assertProposalNamespaces(params.optionalNamespaces);
  if (params.pairingTopic !== undefined) hex32(params.pairingTopic, 'Session pairing topic');
}

export function assertSettlement(value: unknown): void {
  const params = record(value, 'Session settlement');
  assertRelay(params.relay);
  assertParticipant(params.controller);
  assertSessionNamespaces(params.namespaces);
  assertExpiry(params.expiry);
  if (params.sessionProperties !== undefined) {
    const properties = record(params.sessionProperties, 'Session properties');
    for (const [key, item] of Object.entries(properties)) {
      text(item, `Session property ${key}`, 1_024, true);
    }
  }
}

export function assertSessionRequest(value: unknown): WcSessionRequestParams {
  const params = record(value, 'Session request');
  parseEvmCaip2(text(params.chainId, 'Session request chain', 41));
  const rawRequest = record(params.request, 'Session request payload');
  const expiry = rawRequest.expiry;
  if (expiry !== undefined && !Number.isSafeInteger(expiry)) {
    throw new Error('Session request expiry is invalid');
  }
  const request = parseEvmRequest(rawRequest);
  return {
    chainId: params.chainId as string,
    request: { ...request, ...(expiry !== undefined ? { expiry: expiry as number } : {}) },
  };
}

export function assertEventParams(value: unknown): WcEventParams {
  const params = record(value, 'Session event');
  parseCaip2(text(params.chainId, 'Session event chain', 41));
  const event = record(params.event, 'Session event payload');
  text(event.name, 'Session event name', 128);
  return { chainId: params.chainId as string, event: { name: event.name as string, data: event.data } };
}

export function assertReason(value: unknown): WcReason {
  const reason = record(value, 'Session reason');
  rpcId(reason.code);
  text(reason.message, 'Session reason message', 512);
  return { code: reason.code as number, message: reason.message as string };
}

export function assertWcKeyPair(value: WcKeyPair): void {
  hex32(value.privateKey, 'WalletConnect private key');
  hex32(value.publicKey, 'WalletConnect public key');
  const derived = x25519.getPublicKey(keyBytes(value.privateKey));
  if (value.publicKey !== bytesToHex(derived)) {
    throw new Error('WalletConnect public key does not match private key');
  }
}

export function success<T>(id: number, result: T): WcJsonRpcSuccess<T> {
  return { jsonrpc: '2.0', id, result };
}

export function failure(id: number, code: number, message: string): WcJsonRpcFailure {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
