/** Stable error codes raised by the SDK before or around an engine call. */
export type SdkErrorCode =
  | 'cancelled'
  | 'confirmation-required'
  | 'config'
  | 'invalid-option'
  | 'invalid-options'
  | 'invalid-request'
  | 'invalid-signal'
  | 'invalid-url'
  | 'unsupported-option'
  | 'watch.output-overlap'
  | 'project.invalid'
  | 'project.invalid-json'
  | 'project.invalid-path'
  | 'project.not-found'
  | 'project.too-large'
  | 'project.unreadable'
  | 'project.unsupported';

/** Codes that describe caller input or configuration, not engine failures. */
export type SdkValidationErrorCode =
  | 'config'
  | 'invalid-option'
  | 'invalid-options'
  | 'invalid-request'
  | 'invalid-signal'
  | 'invalid-url'
  | 'unsupported-option';

/** Bounded, JSON-serializable values attached to an SDK error. */
export type SdkErrorDetails = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export interface SdkErrorOptions extends ErrorOptions {
  details?: SdkErrorDetails | undefined;
}

export interface SdkErrorJSON {
  name: string;
  code: SdkErrorCode;
  message: string;
  details?: SdkErrorDetails;
}

/** Errors raised by the SDK before or around an engine call. */
export class SdkError extends Error {
  override name = 'SdkError';
  readonly code: SdkErrorCode;
  readonly details?: SdkErrorDetails;

  constructor(code: SdkErrorCode, message: string, options?: SdkErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    if (options?.details !== undefined) this.details = { ...options.details };
  }

  /** JSON-serializable summary; the optional `cause` is never included. */
  toJSON(): SdkErrorJSON {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

/** Invalid caller input, configuration, URL, signal or option. */
export class SdkValidationError extends SdkError {
  override name = 'SdkValidationError';
  override readonly code: SdkValidationErrorCode;

  constructor(code: SdkValidationErrorCode, message: string, options?: SdkErrorOptions) {
    super(code, message, options);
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

/** Raised when an operation stops because its AbortSignal was aborted. */
export class SdkCancelledError extends SdkError {
  override name = 'SdkCancelledError';

  constructor(message = 'Operation cancelled.', options?: ErrorOptions) {
    super('cancelled', message, options);
  }
}

/** Cross-realm-safe check for SDK-raised errors. */
export function isSdkError(value: unknown): value is SdkError {
  return (
    value instanceof SdkError ||
    (value instanceof Error &&
      value.name.startsWith('Sdk') &&
      'code' in value &&
      typeof value.code === 'string')
  );
}
