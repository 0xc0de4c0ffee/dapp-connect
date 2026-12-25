import {
  OPTIONAL_CONTROL_METHODS,
  type SessionRequest,
  type SessionResponse,
} from '../wire/types.ts';
import {
  isControlMethod,
  isSessionMethod,
} from '../wire/validation.ts';
import type { MethodRegistry } from './registry.ts';
import type { Selection } from './selection.ts';
import { ProtocolError, closedParams, emptyParams } from '../errors.ts';
import type { SessionProfile } from '../profiles.ts';

export interface ControlContext {
  profile: SessionProfile;
  optionalControls: ReadonlySet<string>;
  selection: Selection;
  methods: MethodRegistry;
  capabilities: () => string[];
  onReconnect: (request: SessionRequest) => SessionResponse | Promise<SessionResponse>;
}

/**
 * Active-session control admission and dispatch. Pairing, reconnect state, and
 * sender binding stay in the endpoint; this class only evaluates a bound
 * active-session request against selection, optional controls, and the method
 * registry.
 */
export class SessionControls {
  constructor(readonly context: ControlContext) {}

  async invoke(request: SessionRequest): Promise<SessionResponse> {
    if (isSessionMethod(request.method) && !isControlMethod(request.method)) {
      return { id: request.id, error: { code: 4200, message: 'Unknown session method' } };
    }
    if (request.method === 'session_event' && !this.context.profile.providerEvents) {
      return { id: request.id, error: { code: 4200, message: 'events require the EVM profile' } };
    }
    if (OPTIONAL_CONTROL_METHODS.includes(request.method) &&
        (!this.context.optionalControls.has(request.method) ||
         !this.context.selection.hasInbound(request.method))) {
      return { id: request.id, error: { code: 4100, message: 'Method is not selected' } };
    }
    switch (request.method) {
      case 'session_ping':
        emptyParams(request.params);
        return { id: request.id, result: true };
      case 'session_close':
        emptyParams(request.params);
        return { id: request.id, result: true };
      case 'session_capabilities':
        emptyParams(request.params);
        return { id: request.id, result: { methods: this.context.capabilities() } };
      case 'session_select': {
        const params = closedParams(request.params, ['methods']);
        let accepted: string[];
        try {
          if (!Array.isArray(params.methods) ||
              !params.methods.includes('session_chunk') ||
              !params.methods.includes('session_chunk_ready')) {
            throw new Error('chunk controls are required');
          }
          accepted = this.context.selection.selectIncoming(
            params.methods,
            (method) => this.context.methods.has(method) ||
              this.context.optionalControls.has(method),
          );
        } catch (error) {
          throw new ProtocolError(error instanceof Error ? error.message : 'selection is invalid');
        }
        return { id: request.id, result: { methods: accepted } };
      }
      case 'session_event':
        try {
          return { id: request.id, result: this.context.methods.acceptEvent(request.params) };
        } catch (error) {
          throw new ProtocolError(error instanceof Error ? error.message : 'event is invalid');
        }
      case 'session_batch':
        return {
          id: request.id,
          result: { results: await this.context.methods.batch(request) },
        };
      case 'session_reconnect':
        return await this.context.onReconnect(request);
      default:
        return await this.context.methods.application(request);
    }
  }
}
