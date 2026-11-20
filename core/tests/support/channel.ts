import type { ConnectionChannel } from 'dapp-connect';

/** In-memory connection channel used by core unit tests. */
export class TestChannel implements ConnectionChannel {
  readonly handlers = new Set<(sender: string, payload: string) => void>();
  readonly sent: Array<{ recipient: string; payload: string }> = [];
  gate: Promise<void> = Promise.resolve();

  constructor(readonly pubkey = '') {}

  async ready(): Promise<void> {
    await this.gate;
  }

  async send(recipient: string, payload: string): Promise<void> {
    this.sent.push({ recipient, payload });
  }

  subscribe(handler: (sender: string, payload: string) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  setRelays(_relays: string[]): void {}

  receive(sender: string, payload: string): void {
    for (const handler of [...this.handlers]) handler(sender, payload);
  }
}
