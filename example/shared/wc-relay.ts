import {
  WalletConnectRelayClient,
  type RelaySubscription,
} from '../../relay/walletconnect/client.ts';

export interface WcRelayMessage {
  topic: string;
  message: string;
}

export interface WcRelayConfig {
  relayUrl: string;
  projectId?: string;
  onMessage: (message: WcRelayMessage) => void;
}

export interface WcRelayConnection {
  readonly mode: 'local' | 'irn';
  subscribe(topic: string): Promise<void>;
  publish(topic: string, message: string, tag?: number): Promise<void>;
  close(): Promise<void>;
}

function localMessage(subscription: RelaySubscription): WcRelayMessage {
  return { topic: subscription.data.topic, message: subscription.data.message };
}

/**
 * Connect through the development relay or the official WalletConnect Core
 * relayer. The official package is example/test-only; core protocol crypto
 * remains the Noble-based implementation under `@dapp-connect/sdk/walletconnect`.
 */
export async function connectWcRelay(config: WcRelayConfig): Promise<WcRelayConnection> {
  if (!config.projectId) {
    const client = await WalletConnectRelayClient.connect({
      url: config.relayUrl,
      onSubscription: (subscription) => config.onMessage(localMessage(subscription)),
    });
    return {
      mode: 'local',
      async subscribe(topic) {
        await client.subscribe(topic);
        const mailbox = await client.fetchMessages(topic);
        for (const item of mailbox.messages) config.onMessage({ topic: item.topic, message: item.message });
      },
      async publish(topic, message, tag = 1108) { await client.publish(topic, message, tag); },
      async close() { client.close(); },
    };
  }

  // Keep the official IRN client out of the default localhost demo bundle.
  const { Core, RELAYER_EVENTS } = await import('@walletconnect/core');
  const core = await Core.init({
    projectId: config.projectId,
    relayUrl: config.relayUrl,
    logger: 'error',
    customStoragePrefix: `dapp-connect-demo-${crypto.randomUUID()}`,
    telemetryEnabled: false,
  });
  const listener = (event: WcRelayMessage): void => config.onMessage(event);
  core.relayer.on(RELAYER_EVENTS.message, listener);
  return {
    mode: 'irn',
    async subscribe(topic) { await core.relayer.subscribe(topic); },
    async publish(topic, message, tag = 1108) {
      await core.relayer.publish(topic, message, {
        ttl: 300,
        tag,
        internal: { throwOnFailedPublish: true },
      });
    },
    async close() {
      core.relayer.off(RELAYER_EVENTS.message, listener);
      await core.relayer.transportClose();
    },
  };
}
