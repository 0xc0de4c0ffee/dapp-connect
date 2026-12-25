import { expect, test } from 'bun:test';
import { startWalletConnectRelay } from '../../../tests/relay/walletconnect/relay.ts';
import {
  WalletConnectRelayClient,
  type RelaySubscription,
} from '../../../tests/relay/walletconnect/client.ts';
import { WalletConnectSession, type WcMetadata } from '@dapp-connect/sdk/walletconnect';
import { decodeWcEnvelope, encodeWcEnvelope } from '@dapp-connect/sdk/walletconnect';
import {
  LOCAL_WC_DAPP_KEY_PAIR,
  LOCAL_WC_WALLET_KEY_PAIR,
} from '@dapp-connect/sdk/walletconnect';

const metadata: WcMetadata = {
  name: 'Live dapp', description: 'Local test', url: 'https://example.com', icons: [],
};
const walletMetadata: WcMetadata = { ...metadata, name: 'Live wallet' };
const address = '0xab16a96D359eC26a11e2C2b3d8f8B8942d5Bfcdb';
const pairingTopic = 'c'.repeat(64);
const pairingKey = '44'.repeat(32);

class Inbox {
  readonly #items: Array<{ topic: string; message: string }> = [];
  push(item: { topic: string; message: string }): void { this.#items.push(item); }
  async next(predicate: (item: { topic: string; message: string }) => boolean): Promise<{ topic: string; message: string }> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const index = this.#items.findIndex(predicate);
      if (index >= 0) return this.#items.splice(index, 1)[0]!;
      await Bun.sleep(10);
    }
    throw new Error('WalletConnect message timed out');
  }
}

test('live local WC relay: proposal, settlement, and encrypted request', async () => {
  const relay = startWalletConnectRelay({ port: 0 });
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
    onSubscription: (item: RelaySubscription) => dappInbox.push({ topic: item.data.topic, message: item.data.message }),
  });
  const walletClient = await WalletConnectRelayClient.connect({
    url: relay.url,
    onSubscription: (item: RelaySubscription) => walletInbox.push({ topic: item.data.topic, message: item.data.message }),
  });
  try {
    await dappClient.subscribe(pairingTopic);
    await walletClient.subscribe(pairingTopic);

    const proposal = dapp.propose(1, {
      relays: [{ protocol: 'irn', data: relay.url }],
      requiredNamespaces: { eip155: { chains: ['eip155:1'], methods: ['eth_chainId'], events: [] } },
    });
    await dappClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(proposal), pairingKey));
    const proposed = await walletInbox.next((item) => {
      const message = JSON.parse(decodeWcEnvelope(item.message, pairingKey));
      return message.method === 'wc_sessionPropose';
    });
    const approval = wallet.approve(JSON.parse(decodeWcEnvelope(proposed.message, pairingKey)), 2, {
      relay: { protocol: 'irn', data: relay.url },
      metadata: walletMetadata,
      namespaces: {
        eip155: { accounts: [`eip155:1:${address}`], methods: ['eth_chainId'], events: [] },
      },
      expiry: Math.floor(Date.now() / 1_000) + 3_600,
    });
    await walletClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(approval.result), pairingKey));
    await walletClient.publish(pairingTopic, encodeWcEnvelope(JSON.stringify(approval.settle), pairingKey));

    const result = await dappInbox.next((item) => {
      const message = JSON.parse(decodeWcEnvelope(item.message, pairingKey));
      return message.id === 1 && message.result !== undefined;
    });
    const settlement = await dappInbox.next((item) => {
      const message = JSON.parse(decodeWcEnvelope(item.message, pairingKey));
      return message.method === 'wc_sessionSettle';
    });
    expect(dapp.settle(
      JSON.parse(decodeWcEnvelope(result.message, pairingKey)),
      JSON.parse(decodeWcEnvelope(settlement.message, pairingKey)),
    ).result).toBe(true);

    const topic = dapp.state.topic!;
    expect(topic).toBe(wallet.state.topic!);
    await dappClient.subscribe(topic);
    await walletClient.subscribe(topic);
    await dappClient.publish(topic, dapp.seal(dapp.request(3, {
      chainId: 'eip155:1', request: { method: 'eth_chainId' },
    })));
    const request = wallet.open((await walletInbox.next((item) => item.topic === topic)).message);
    const response = await wallet.receive(request);
    await walletClient.publish(topic, wallet.seal(response));
    const opened = dapp.open((await dappInbox.next((item) => {
      if (item.topic !== topic) return false;
      const message = dapp.open(item.message) as Record<string, unknown>;
      return 'result' in message || 'error' in message;
    })).message);
    expect(opened).toEqual({ jsonrpc: '2.0', id: 3, result: '0x1' });
    expect(relay.stats()).toMatchObject({ published: expect.any(Number), topics: expect.any(Number) });
    expect(relay.stats().published).toBeGreaterThanOrEqual(4);
  } finally {
    dappClient.close();
    walletClient.close();
    dapp.close();
    wallet.close();
    relay.close();
  }
});
