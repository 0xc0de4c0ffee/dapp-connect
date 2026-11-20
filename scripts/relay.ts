import { startNostrRelay } from '../relay/nostr/relay.ts';

const port = Number(process.env.PORT ?? 4444);
const hostname = process.env.HOST ?? '127.0.0.1';
const relay = startNostrRelay({ port, hostname });

console.log(`DappConnect local Nostr relay: ${relay.url} (in-memory)`);

const shutdown = (): void => {
  relay.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
