import { startWalletConnectRelay } from '../relay/walletconnect/relay.ts';

const port = Number(process.env.PORT ?? 4445);
const hostname = process.env.HOST ?? '127.0.0.1';
const relay = startWalletConnectRelay({ port, hostname });

console.log(`DappConnect local WalletConnect relay: ${relay.url} (in-memory)`);

const shutdown = (): void => {
  relay.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
