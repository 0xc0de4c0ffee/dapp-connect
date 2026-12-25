import { asMethods } from '../wire/validation.ts';

export interface MethodAdmission {
  hasInbound(method: string): boolean;
}

/** Directional method selection; admission only, never authorization. */
export class Selection implements MethodAdmission {
  #inbound = new Set<string>();
  #outbound = new Set<string>();
  #listeners = new Set<(methods: string[]) => void>();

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

  onInboundChange(listener: (methods: string[]) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  selectIncoming(value: unknown, available: (method: string) => boolean): string[] {
    const requested = asMethods(value);
    const accepted = requested.filter(available).sort();
    this.#inbound = new Set(accepted);
    for (const listener of [...this.#listeners]) {
      try { listener([...accepted]); } catch { /* listener errors stay isolated */ }
    }
    return accepted;
  }

  selectOutgoing(value: unknown, requested: string[]): string[] {
    const selected = asMethods(value);
    const allowed = new Set(requested);
    if (selected.some((method) => !allowed.has(method))) {
      throw new Error('selection response is invalid');
    }
    this.#outbound = new Set(selected);
    return selected;
  }

  clear(): void {
    this.#inbound.clear();
    this.#outbound.clear();
    this.#listeners.clear();
  }
}
