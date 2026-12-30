import type { JobSummary } from '@shared/types';

const secondaryButton =
  'rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';

const kindLabel: Record<JobSummary['kind'], string> = {
  plan: 'Planning',
  preview: 'Preview',
  record: 'Recording',
  export: 'Export',
  regenerate: 'Regeneration',
};

/**
 * Progress and log for the active job, with the progress bar exposed as a
 * real progressbar and the log as a polite live region.
 */
export function JobPanel({
  job,
  logLines,
  onCancel,
}: {
  job: JobSummary;
  logLines: string[];
  onCancel: () => void;
}) {
  const percent = Math.round(job.progress * 100);
  // A preview or a plan reports log lines, not a measurable fraction: no fake bar.
  const showProgress = job.progress > 0;
  return (
    <section
      aria-labelledby="job-heading"
      className="grid gap-4 rounded-xl border border-line bg-surface p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="job-heading" className="text-sm font-semibold uppercase tracking-wide text-muted">
          {kindLabel[job.kind]} · {job.status}
        </h2>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-muted">{percent}%</span>
          <button
            type="button"
            className={secondaryButton}
            disabled={job.status !== 'running'}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </div>
      {showProgress && (
        <div
          role="progressbar"
          aria-label={`${job.kind} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-2 overflow-hidden rounded-full bg-track"
        >
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <div
        aria-live="polite"
        aria-label="Run log"
        className="grid gap-1 font-mono text-xs text-muted"
      >
        {logLines.length === 0 && <p className="text-muted">Waiting for output…</p>}
        {logLines.map((line, index) => (
          <p key={index} className="truncate">
            {line}
          </p>
        ))}
        {job.error && (
          <p role="alert" className="text-danger">
            {job.error}
          </p>
        )}
      </div>
    </section>
  );
}
