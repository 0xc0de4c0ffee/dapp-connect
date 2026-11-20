import { startWalletConnectRelay } from '../relay/walletconnect/relay.ts';
import { WalletConnectRelayClient, type RelaySubscription } from '../relay/walletconnect/client.ts';
import { WalletConnectSession, type WcMetadata } from '@dapp-connect/sdk/walletconnect';
import { decodeWcEnvelope, encodeWcEnvelope } from '@dapp-connect/sdk/walletconnect';
import {
  LOCAL_WC_DAPP_KEY_PAIR,
  LOCAL_WC_WALLET_KEY_PAIR,
} from '@dapp-connect/sdk/walletconnect';

const relay = startWalletConnectRelay({ port: 0 });
const address = '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
const metadata: WcMetadata = {
  name: 'Local dapp',
  description: 'DappConnect local WC relay test',
  url: 'https://example.com',
  icons: [],
};
const walletMetadata: WcMetadata = { ...metadata, name: 'Local wallet' };
const expiry = Math.floor(Date.now() / 1_000) + 3_600;
const pairingTopic = 'a'.repeat(64);
const pairingKey = '11'.repeat(32);

interface Envelope { topic: string; message: string }

class Inbox {
  readonly #items: Envelope[] = [];
  readonly #waiters: Array<{ predicate: (item: Envelope) => boolean; resolve: (item: Envelope) => void }> = [];

  push(item: Envelope): void {
    const index = this.#waiters.findIndex((waiter) => waiter.predicate(item));
    if (index >= 0) {
      const [waiter] = this.#waiters.splice(index, 1);
      waiter!.resolve(item);
      return;
    }
    this.#items.push(item);
  }

  next(predicate: (item: Envelope) => boolean, timeoutMs = 5_000): Promise<Envelope> {
    const index = this.#items.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.#items.splice(index, 1)[0]!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiterIndex = this.#waiters.findIndex((waiter) => waiter.resolve === wrapped);
        if (waiterIndex >= 0) this.#waiters.splice(waiterIndex, 1);
        reject(new Error('WalletConnect relay message timed out'));
      }, timeoutMs);
      const wrapped = (item: Envelope) => { clearTimeout(timer); resolve(item); };
      this.#waiters.push({ predicate, resolve: wrapped });
    });
  }
}

function envelope(item: RelaySubscription): Envelope {
  return { topic: item.data.topic, message: item.data.message };
}

const dappInbox = new Inbox();
const walletInbox = new Inbox();

const dapp = new WalletConnectSession('dapp', { metadata, keyPair: LOCAL_WC_DAPP_KEY_PAIR });
const wallet = new WalletConnectSession('wallet', {
  metadata: walletMetadata,
  keyPair: LOCAL_WC_WALLET_KEY_PAIR,
  onRequest: (params) => params.request.method === 'eth_chainId' ? '0x1' : '0xunsupported',
});

const dappClient = await WalletConnectRelayClient.connect({
  url: relay.url,
  onSubscription: (subscription) => { dappInbox.push(envelope(subscription)); },
});
const walletClient = await WalletConnectRelayClient.connect({
  url: relay.url,
  onSubscription: (subscription) => { walletInbox.push(envelope(subscription)); },
});

try {
  await dappClient.subscribe(pairingTopic);
  await walletClient.subscribe(pairingTopic);

  // Rejection travels over the same pairing topic.
  const rejectedDapp = new WalletConnectSession('dapp', {
    metadata, keyPair: LOCAL_WC_DAPP_KEY_PAIR,
  });
  const rejected = rejectedDapp.propose(1, {
    relays: [{ protocol: 'irn', data: relay.url }],
    requiredNamespaces: { eip155: { chains: ['eip155:1'], methods: ['eth_chainId'], events: [] } },
  });
  await dappClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(rejected), pairingKey));
  const rejection = await walletInbox.next((item) => JSON.parse(decodeWcEnvelope(item.message, pairingKey)).id === 1);
  if (JSON.parse(decodeWcEnvelope(rejection.message, pairingKey)).method !== 'wc_sessionPropose') {
    throw new Error('WC proposal was not delivered');
  }
  await walletClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify({
    jsonrpc: '2.0', id: 1, error: { code: 5000, message: 'User rejected' },
  }), pairingKey));
  const rejectedResponse = JSON.parse(decodeWcEnvelope(
    (await dappInbox.next((item) => {
      const message = JSON.parse(decodeWcEnvelope(item.message, pairingKey));
      return message.id === 1 && message.error !== undefined;
    })).message,
    pairingKey,
  ));
  if (rejectedResponse.error?.code !== 5000) throw new Error('WC rejection was not delivered');

  const proposal = dapp.propose(2, {
    relays: [{ protocol: 'irn', data: relay.url }],
    requiredNamespaces: { eip155: { chains: ['eip155:1'], methods: ['eth_chainId'], events: [] } },
  });
  await dappClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(proposal), pairingKey));
  const proposed = await walletInbox.next((item) => JSON.parse(decodeWcEnvelope(item.message, pairingKey)).id === 2);
  const approval = wallet.approve(JSON.parse(decodeWcEnvelope(proposed.message, pairingKey)), 3, {
    relay: { protocol: 'irn', data: relay.url },
    metadata: walletMetadata,
    namespaces: {
      eip155: { accounts: [`eip155:1:${address}`], methods: ['eth_chainId'], events: [] },
    },
    expiry,
  });
  await walletClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(approval.result), pairingKey));
  await walletClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(approval.settle), pairingKey));

  const result = JSON.parse(decodeWcEnvelope(
    (await dappInbox.next((item) => {
      const message = JSON.parse(decodeWcEnvelope(item.message, pairingKey));
      return message.id === 2 && message.result !== undefined;
    })).message,
    pairingKey,
  ));
  const settlement = JSON.parse(decodeWcEnvelope(
    (await dappInbox.next((item) => JSON.parse(decodeWcEnvelope(item.message, pairingKey)).method === 'wc_sessionSettle')).message,
    pairingKey,
  ));
  if (dapp.settle(result, settlement).result !== true) throw new Error('WC settlement failed');
  await dappClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify({
    jsonrpc: '2.0', id: settlement.id, result: true,
  }), pairingKey));
  await walletInbox.next((item) => JSON.parse(decodeWcEnvelope(item.message, pairingKey)).id === settlement.id);
  wallet.acknowledge(settlement.id);

  const topic = dapp.state.topic;
  if (!topic || topic !== wallet.state.topic) throw new Error('WC session topic was not established');
  await dappClient.subscribe(topic);
  await walletClient.subscribe(topic);

  await dappClient.publish(topic, dapp.seal(dapp.request(4, {
    chainId: 'eip155:1',
    request: { method: 'eth_chainId' },
  })));
  const request = wallet.open(
    (await walletInbox.next((item) => item.topic === topic)).message,
  ) as Record<string, unknown>;
  const response = await wallet.receive(request);
  await walletClient.publish(topic, wallet.seal(response));
  const opened = dapp.open((await dappInbox.next((item) => {
    if (item.topic !== topic) return false;
    const message = dapp.open(item.message) as Record<string, unknown>;
    return 'result' in message || 'error' in message;
  })).message);
  if (JSON.stringify(opened) !== JSON.stringify({ jsonrpc: '2.0', id: 4, result: '0x1' })) {
    throw new Error(`Unexpected WC relay response: ${JSON.stringify(opened)}`);
  }
  console.log('wc-relay: proposal, rejection, settlement, and encrypted request passed');
} finally {
  dappClient.close();
  walletClient.close();
  dapp.close();
  wallet.close();
  console.log(`wc-relay: stats ${JSON.stringify(relay.stats())}`);
  relay.close();
}
