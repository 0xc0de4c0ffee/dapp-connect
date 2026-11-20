export type Nip46ErrorCode =
  | 'invalid_input'
  | 'invalid_response'
  | 'not_connected'
  | 'conflict'
  | 'timeout'
  | 'closed'
  | 'cancelled'
  | 'not_agreed'
  | 'remote_error'
  | 'secret_reused'
  | 'store_error';

export class Nip46Error extends Error {
  override readonly name = 'Nip46Error';
  readonly code: Nip46ErrorCode;

  constructor(message: string, code: Nip46ErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
