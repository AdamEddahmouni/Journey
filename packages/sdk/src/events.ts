import { redactDiagnosticText } from '@journey/core';

/** Operations that emit progress events. Names are stable in API version 1. */
export type SdkOperation =
  | 'plan'
  | 'record'
  | 'export'
  | 'batch'
  | 'watch'
  | 'drift.baseline.create'
  | 'drift.baseline.compare'
  | 'drift.baseline.accept'
  | 'drift.baseline.rollback'
  | 'drift.repair.apply'
  | 'drift.regenerate';

/** One bounded progress or lifecycle event. Never contains credentials or page HTML. */
export type SdkEvent =
  | {
      type: 'start';
      operation: SdkOperation;
      timestamp: string;
      itemId?: string;
      message?: string;
    }
  | {
      type: 'progress';
      operation: SdkOperation;
      timestamp: string;
      itemId?: string;
      message: string;
      /** Completion fraction from 0 to 1 when the engine reports one. */
      fraction?: number;
    }
  | {
      type: 'complete';
      operation: SdkOperation;
      timestamp: string;
      itemId?: string;
      elapsedMs: number;
      message?: string;
    }
  | {
      type: 'error';
      operation: SdkOperation;
      timestamp: string;
      itemId?: string;
      message: string;
      code?: string;
    };

export type SdkEventListener = (event: SdkEvent) => void;

const MAX_EVENT_MESSAGE = 600;

export function safeEventMessage(value: string): string {
  const redacted = redactDiagnosticText(value)
    .replace(/\p{Cc}+/gu, ' ')
    .trim();
  const safe = redacted === '' ? '[redacted]' : redacted;
  return safe.length > MAX_EVENT_MESSAGE ? `${safe.slice(0, MAX_EVENT_MESSAGE - 1)}…` : safe;
}

export function safeItemId(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed.slice(0, 64);
}

export function emitEvent(listener: SdkEventListener | undefined, event: SdkEvent): void {
  try {
    listener?.(event);
  } catch {
    // A progress listener must never change an operation's outcome.
  }
}

export function startEvent(
  operation: SdkOperation,
  options: { itemId?: string | undefined; message?: string | undefined } = {},
): SdkEvent {
  const itemId = safeItemId(options.itemId);
  return {
    type: 'start',
    operation,
    timestamp: new Date().toISOString(),
    ...(itemId === undefined ? {} : { itemId }),
    ...(options.message === undefined ? {} : { message: safeEventMessage(options.message) }),
  };
}

export function progressEvent(
  operation: SdkOperation,
  message: string,
  options: { fraction?: number | undefined; itemId?: string | undefined } = {},
): SdkEvent {
  const itemId = safeItemId(options.itemId);
  const fraction =
    typeof options.fraction === 'number' && Number.isFinite(options.fraction)
      ? Math.min(1, Math.max(0, options.fraction))
      : undefined;
  return {
    type: 'progress',
    operation,
    timestamp: new Date().toISOString(),
    message: safeEventMessage(message),
    ...(itemId === undefined ? {} : { itemId }),
    ...(fraction === undefined ? {} : { fraction }),
  };
}

export function completeEvent(
  operation: SdkOperation,
  elapsedMs: number,
  options: { itemId?: string | undefined; message?: string | undefined } = {},
): SdkEvent {
  const itemId = safeItemId(options.itemId);
  return {
    type: 'complete',
    operation,
    timestamp: new Date().toISOString(),
    elapsedMs: Math.max(0, Math.round(elapsedMs)),
    ...(itemId === undefined ? {} : { itemId }),
    ...(options.message === undefined ? {} : { message: safeEventMessage(options.message) }),
  };
}

export function errorEvent(
  operation: SdkOperation,
  error: unknown,
  options: { itemId?: string | undefined } = {},
): SdkEvent {
  const itemId = safeItemId(options.itemId);
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  return {
    type: 'error',
    operation,
    timestamp: new Date().toISOString(),
    message: safeEventMessage(message),
    ...(itemId === undefined ? {} : { itemId }),
    ...(code === undefined ? {} : { code }),
  };
}
