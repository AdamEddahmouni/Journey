import {
  studioApiFailureKind,
  studioApiRecoveryHint,
  studioApiUserMessage,
} from '@/lib/api-errors';

/** Inline load failure for a sidebar panel, with optional retry. */
export function PanelApiError({
  error,
  onRetry,
  retryLabel = 'Retry',
}: {
  error: unknown;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const message = studioApiUserMessage(error);
  const hint = studioApiRecoveryHint(studioApiFailureKind(error));
  const showHint = hint !== null && hint !== message;

  return (
    <div
      role="alert"
      className="grid gap-2 rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2 text-sm text-red-300"
    >
      <p className="break-words">{message}</p>
      {showHint && <p className="text-xs text-red-200/80">{hint}</p>}
      {onRetry && (
        <button
          type="button"
          className="inline-flex min-h-7 w-fit items-center rounded border border-red-800 px-2 text-xs text-red-200 hover:border-red-600"
          onClick={onRetry}
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}
