/** Errors raised by the SDK before or around an engine call. */
export class SdkError extends Error {
  override name = 'SdkError';
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * Raised when a state-changing operation is missing its explicit confirmation.
 * Baseline replacement, rollback, project repair and replacement regeneration
 * never proceed on a default or implied confirmation.
 */
export class SdkConfirmationError extends SdkError {
  override name = 'SdkConfirmationError';

  constructor(message: string) {
    super('confirmation-required', message);
  }
}
