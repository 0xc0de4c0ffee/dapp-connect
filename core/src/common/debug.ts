/** Explicit, bounded diagnostics shared by core protocols. */

export type DebugLevel = 'debug' | 'info' | 'warn' | 'error';
export type DebugValue = string | number | boolean | null;

export interface DebugEvent {
  readonly at: number;
  readonly scope: string;
  readonly action: string;
  readonly level: DebugLevel;
  readonly details?: Readonly<Record<string, DebugValue>>;
}

/** Explicit opt-in diagnostics callback. Core and SDK never log by default. */
export type DebugHandler = (event: DebugEvent) => void;

/** Emit an immutable diagnostic without allowing debug code to affect runtime behavior. */
export function emitDebug(
  handler: DebugHandler | undefined,
  scope: string,
  action: string,
  details?: Record<string, DebugValue>,
  level: DebugLevel = 'debug',
): void {
  if (!handler) return;
  const event = Object.freeze({
    at: Date.now(),
    scope,
    action,
    level,
    ...(details ? { details: Object.freeze({ ...details }) } : {}),
  });
  try { handler(event); } catch { /* Diagnostics must never change protocol behavior. */ }
}

/** Bounded in-memory recorder for tests and local troubleshooting. */
export class DebugRecorder {
  readonly #events: DebugEvent[] = [];
  readonly limit: number;
  readonly handler: DebugHandler;

  constructor(limit = 256) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4_096) {
      throw new Error('Debug recorder limit is invalid');
    }
    this.limit = limit;
    this.handler = (event) => {
      this.#events.push(structuredClone(event));
      if (this.#events.length > this.limit) this.#events.shift();
    };
  }

  snapshot(): readonly DebugEvent[] {
    return Object.freeze(this.#events.map((event) => Object.freeze({
      ...event,
      ...(event.details ? { details: Object.freeze({ ...event.details }) } : {}),
    })));
  }

  clear(): void {
    this.#events.length = 0;
  }
}
