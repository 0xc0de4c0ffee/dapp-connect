import { type EvmRequestArguments } from 'dapp-connect';
import { WalletConnectSession, decodeWcEnvelope, encodeWcEnvelope, formatWcUri, isWcPairingExpired, parseCaip10, parseWcUri, type WcMetadata, type WcPairing, type WcProposalNamespaces, type WcSessionNamespaces } from '@dapp-connect/sdk/walletconnect';
import type { WalletConnectAdapter, WalletConnectConfig } from '@dapp-connect/sdk';
import { DEMO_EVM_METHODS } from './config.ts';
import type { DemoWalletCapabilities } from './wallet-capabilities.ts';
import { connectWcRelay, type WcRelayConnection, type WcRelayMessage } from './wc-relay.ts';

interface InboxWaiter {
  predicate: (item: WcRelayMessage) => boolean;
  resolve: (item: WcRelayMessage) => void;
}

class Inbox {
  readonly #items: WcRelayMessage[] = [];
  readonly #seen = new Set<string>();
  readonly #seenOrder: string[] = [];
  readonly #waiters: InboxWaiter[] = [];

  push(item: WcRelayMessage): void {
    const key = `${item.topic}:${item.message}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.#seenOrder.push(key);
    if (this.#seenOrder.length > 512) this.#seen.delete(this.#seenOrder.shift()!);
    const index = this.#waiters.findIndex((waiter) => {
      try { return waiter.predicate(item); } catch { return false; }
    });
    if (index >= 0) {
      this.#waiters.splice(index, 1)[0]!.resolve(item);
      return;
    }
    this.#items.push(item);
    if (this.#items.length > 256) this.#items.shift();
  }

  next(predicate: (item: WcRelayMessage) => boolean, timeoutMs = 30_000): Promise<WcRelayMessage> {
    const index = this.#items.findIndex((item) => {
      try { return predicate(item); } catch { return false; }
    });
    if (index >= 0) return Promise.resolve(this.#items.splice(index, 1)[0]!);
    return new Promise((resolve, reject) => {
      const wrapped = (item: WcRelayMessage): void => { clearTimeout(timer); resolve(item); };
      const timer = setTimeout(() => {
        const index = this.#waiters.findIndex((waiter) => waiter.resolve === wrapped);
        if (index >= 0) this.#waiters.splice(index, 1);
        reject(new Error('WalletConnect relay message timed out'));
      }, timeoutMs);
      this.#waiters.push({ predicate, resolve: wrapped });
    });
  }
}

function metadata(name: string): WcMetadata {
  return { name, description: 'Dapp Connect WalletConnect v2 demo', url: location.origin, icons: [] };
}

function relayConfig(config: WalletConnectConfig, inbox: Inbox, onLog?: (message: string) => void) {
  const relayUrl = config.relayUrl ?? 'wss://relay.walletconnect.org';
  return {
    relayUrl,
    ...(config.projectId ? { projectId: config.projectId } : {}),
    onMessage: (item: WcRelayMessage) => {
      inbox.push(item);
      onLog?.(`WC <- ${item.topic.slice(0, 10)}…`);
    },
  };
}

function required(chain: string): WcProposalNamespaces {
  return {
    eip155: {
      chains: [chain],
      methods: [...DEMO_EVM_METHODS],
      events: [],
    },
  };
}

function approved(chain: string, account: string): WcSessionNamespaces {
  return {
    eip155: {
      accounts: [`${chain}:${account}`],
      methods: [...required(chain).eip155!.methods],
      events: [],
    },
  };
}

export interface WcDappOptions {
  caipChainId: string;
  onLog?: (message: string) => void;
}

export interface WcWalletOptions extends WcDappOptions {
  capabilities: DemoWalletCapabilities;
  account: () => string;
}

/** Dapp adapter using our WC session/crypto over local relay or authenticated IRN. */
export function walletConnectDapp(options: WcDappOptions): WalletConnectAdapter {
  let relay: WcRelayConnection | undefined;
  let session: WalletConnectSession | undefined;
  let inbox: Inbox | undefined;
  let pairing: WcPairing | undefined;
  let topic: string | undefined;
  let nextId = 3;
  return {
    async prepare() {
      const expiresAt = Math.floor(Date.now() / 1_000) + 300;
      const uri = formatWcUri({
        relay: { protocol: 'irn' },
        expiryTimestamp: expiresAt,
      });
      pairing = parseWcUri(uri);
      return { kind: 'qr', uri, expiresAt };
    },
    async connect(config) {
      if (!pairing) throw new Error('WalletConnect pairing was not prepared');
      if (isWcPairingExpired(pairing)) throw new Error('WalletConnect pairing has expired');
      inbox = new Inbox();
      relay = await connectWcRelay(relayConfig(config, inbox, options.onLog));
      session = new WalletConnectSession('dapp', { metadata: metadata('Example dapp') });
      await relay.subscribe(pairing.topic);
      const proposal = session.propose(1, {
        relays: [pairing.relay],
        requiredNamespaces: required(options.caipChainId),
        pairingTopic: pairing.topic,
      });
      await relay.publish(pairing.topic, encodeWcEnvelope(JSON.stringify(proposal), pairing.symKey), 1100);
      const responseEnvelope = await inbox.next((item) => {
        const message = JSON.parse(decodeWcEnvelope(item.message, pairing!.symKey));
        return item.topic === pairing!.topic && message.id === 1 && message.result !== undefined;
      });
      const settlementEnvelope = await inbox.next((item) => {
        const message = JSON.parse(decodeWcEnvelope(item.message, pairing!.symKey));
        return item.topic === pairing!.topic && message.method === 'wc_sessionSettle';
      });
      const settlementResponse = session.settle(
        JSON.parse(decodeWcEnvelope(responseEnvelope.message, pairing.symKey)),
        JSON.parse(decodeWcEnvelope(settlementEnvelope.message, pairing.symKey)),
      );
      topic = session.state.topic;
      if (!topic) throw new Error('WalletConnect topic was not established');
      await relay.subscribe(topic);
      await relay.publish(topic, session.seal(settlementResponse), 1103);
      const accounts = Object.values(session.state.namespaces ?? {})
        .flatMap((scope) => scope.accounts)
        .map((account) => parseCaip10(account).address);
      pairing = undefined;
      return { kind: 'walletconnect', accounts, chainId: `0x${BigInt(options.caipChainId.split(':')[1]!).toString(16)}` };
    },
    async request(request: EvmRequestArguments) {
      if (!relay || !session || !inbox || !topic) throw new Error('WalletConnect is not connected');
      const id = nextId++;
      const outbound = session.request(id, { chainId: options.caipChainId, request });
      await relay.publish(topic, session.seal(outbound), 1108);
      const response = await inbox.next((item) => {
        if (item.topic !== topic) return false;
        try {
          const message = session!.open(item.message) as { id?: number; result?: unknown; error?: unknown };
          return message.id === id && ('result' in message || 'error' in message);
        } catch { return false; }
      });
      const decoded = session.open(response.message) as {
        result?: unknown;
        error?: { code?: number; message?: string };
      };
      if (decoded.error) {
        const error = new Error(decoded.error.message ?? 'WalletConnect request failed') as Error & { code?: number };
        if (decoded.error.code !== undefined) error.code = decoded.error.code;
        throw error;
      }
      return decoded.result;
    },
    async disconnect() {
      session?.close();
      await relay?.close();
      relay = undefined;
      session = undefined;
      inbox = undefined;
      topic = undefined;
      pairing = undefined;
    },
  };
}

/** Wallet adapter accepting a scanned/pasted `wc:` URI and serving our WC session. */
export function walletConnectWallet(options: WcWalletOptions): WalletConnectAdapter {
  let relay: WcRelayConnection | undefined;
  let session: WalletConnectSession | undefined;
  return {
    async connect(config, input) {
      if (typeof input !== 'string') throw new Error('WalletConnect pairing URI is required');
      const pairing = parseWcUri(input.trim());
      if (isWcPairingExpired(pairing)) throw new Error('WalletConnect pairing has expired');
      const inbox = new Inbox();
      relay = await connectWcRelay(relayConfig(config, inbox, options.onLog));
      session = new WalletConnectSession('wallet', {
        metadata: metadata('Dapp Connect wallet'),
        onRequest: (params) => options.capabilities.request(params.request),
      });
      await relay.subscribe(pairing.topic);
      const proposed = await inbox.next((item) => {
        const message = JSON.parse(decodeWcEnvelope(item.message, pairing.symKey));
        return item.topic === pairing.topic && message.method === 'wc_sessionPropose';
      });
      const proposal = JSON.parse(decodeWcEnvelope(proposed.message, pairing.symKey));
      const approval = session.approve(proposal, 2, {
        relay: pairing.relay,
        metadata: metadata('Dapp Connect wallet'),
        namespaces: approved(options.caipChainId, options.account()),
        expiry: Math.floor(Date.now() / 1_000) + 3_600,
      });
      const topic = session.state.topic;
      if (!topic) throw new Error('WalletConnect topic was not established');
      await relay.subscribe(topic);
      await relay.publish(pairing.topic, encodeWcEnvelope(JSON.stringify(approval.result), pairing.symKey), 1101);
      await relay.publish(pairing.topic, encodeWcEnvelope(JSON.stringify(approval.settle), pairing.symKey), 1102);
      const acknowledgement = await inbox.next((item) => {
        if (item.topic !== topic) return false;
        try {
          const message = session!.open(item.message) as { id?: number; result?: unknown };
          return message.id === approval.settle.id && message.result === true;
        } catch { return false; }
      });
      session.open(acknowledgement.message);
      session.acknowledge(approval.settle.id);
      const activeSession = session;
      const activeRelay = relay;
      const listener = async (item: WcRelayMessage): Promise<void> => {
        if (item.topic !== topic || activeSession.state.status !== 'active') return;
        try {
          const message = activeSession.open(item.message) as { method?: unknown };
          if (typeof message.method !== 'string') return;
          const response = await activeSession.receive(message);
          await activeRelay.publish(topic, activeSession.seal(response), 1109);
        } catch (error) {
          options.onLog?.(`WC request failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      // Messages are already routed into the inbox. Keep a pump alive for requests.
      void (async () => {
        while (activeSession.state.status === 'active') {
          try { await listener(await inbox.next((item) => item.topic === topic)); }
          catch { return; }
        }
      })();
      return { kind: 'walletconnect', accounts: [options.account()], chainId: `0x${BigInt(options.caipChainId.split(':')[1]!).toString(16)}` };
    },
    async disconnect() {
      session?.close();
      await relay?.close();
      relay = undefined;
      session = undefined;
    },
  };
}
