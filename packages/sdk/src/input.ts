import { resolve } from 'node:path';
import { SdkCancelledError, SdkValidationError } from './errors.js';

/** Return a plain object for runtime option validation; throw before any work starts. */
export function assertOptionsObject<T extends object>(value: T, label: string): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new SdkValidationError('invalid-request', `${label} must be an object.`);
  }
  return value;
}

/** Validate an optional AbortSignal without coercing arbitrary event emitters. */
export function assertSignal(value: unknown, label: string): AbortSignal | undefined {
  if (value === undefined) return undefined;
  if (
    value === null ||
    typeof value !== 'object' ||
    typeof (value as { aborted?: unknown }).aborted !== 'boolean' ||
    typeof (value as { addEventListener?: unknown }).addEventListener !== 'function' ||
    typeof (value as { removeEventListener?: unknown }).removeEventListener !== 'function'
  ) {
    throw new SdkValidationError('invalid-signal', `${label} must be an AbortSignal.`);
  }
  return value as AbortSignal;
}

/** Throw the SDK's typed cancellation error when a signal is already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined, label = 'Operation'): void {
  if (!signal?.aborted) return;
  throw new SdkCancelledError(
    `${label} cancelled.`,
    signal.reason === undefined ? undefined : { cause: signal.reason },
  );
}

/** Normalize an error thrown during an aborted operation to SdkCancelledError. */
export function asCancellation(error: unknown, signal: AbortSignal | undefined): unknown {
  if (error instanceof SdkCancelledError) return error;
  if (signal?.aborted) {
    return new SdkCancelledError(
      'Operation cancelled.',
      error === undefined ? undefined : { cause: error },
    );
  }
  return error;
}

/** Validate bounded batch/watch concurrency before any run begins. */
export function resolveConcurrency(
  value: number | undefined,
  fallback: number,
  maximum: number,
  label = 'concurrency',
): number {
  const chosen = value ?? fallback;
  if (!Number.isInteger(chosen) || chosen < 1 || chosen > maximum) {
    throw new SdkValidationError(
      'invalid-option',
      `${label} must be an integer between 1 and ${maximum}.`,
      { details: { option: label } },
    );
  }
  return chosen;
}

/** Validate and resolve optional watch paths. */
export function resolveWatchPaths(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new SdkValidationError('invalid-option', 'watchPaths must be an array of paths.');
  }
  return value.map((entry: unknown) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new SdkValidationError(
        'invalid-option',
        'watchPaths entries must be non-empty strings.',
      );
    }
    return resolve(entry);
  });
}

/** Validate a finite, non-negative millisecond option. */
export function assertDurationOption(
  value: number | undefined,
  label: string,
  options: { allowZero?: boolean } = {},
): void {
  if (value === undefined) return;
  const minimum = options.allowZero === true ? 0 : 1;
  if (!Number.isFinite(value) || value < minimum) {
    throw new SdkValidationError(
      'invalid-option',
      `${label} must be a finite number${minimum === 0 ? ' >= 0' : ' >= 1'} milliseconds.`,
    );
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseHttpUrl(value: string, label = 'url'): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SdkValidationError('invalid-url', `${label} must be a non-empty http(s) URL.`, {
      details: { field: label },
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new SdkValidationError('invalid-url', `${label} must be an absolute http(s) URL.`, {
      cause: error,
      details: { field: label },
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SdkValidationError('invalid-url', `${label} must use http or https.`, {
      details: { field: label },
    });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SdkValidationError('invalid-url', `${label} must not contain credentials.`, {
      details: { field: label },
    });
  }
  return parsed.toString();
}
