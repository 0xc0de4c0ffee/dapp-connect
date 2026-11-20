import { asMethods } from './session-utils.ts';

export interface MethodAdmission {
  hasInbound(method: string): boolean;
}

/** Directional ERC-X method selection; admission only, never authorization. */
export class ErcXSelection implements MethodAdmission {
  #inbound = new Set<string>();
  #outbound = new Set<string>();

  inbound(): string[] {
    return [...this.#inbound].sort();
  }

  outbound(): string[] {
    return [...this.#outbound].sort();
  }

  hasInbound(method: string): boolean {
    return this.#inbound.has(method);
  }

  hasOutbound(method: string): boolean {
    return this.#outbound.has(method);
  }

  selectIncoming(value: unknown, available: (method: string) => boolean): string[] {
    const requested = asMethods(value);
    const accepted = requested.filter(available).sort();
    this.#inbound = new Set(accepted);
    return accepted;
  }

  selectOutgoing(value: unknown, requested: string[]): string[] {
    const selected = asMethods(value);
    const allowed = new Set(requested);
    if (selected.some((method) => !allowed.has(method))) {
      throw new Error('ERC-X selection response is invalid');
    }
    this.#outbound = new Set(selected);
    return selected;
  }

  clear(): void {
    this.#inbound.clear();
    this.#outbound.clear();
  }
}
