import type { JobSummary } from '@shared/types';

const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';

const kindLabel: Record<JobSummary['kind'], string> = {
  plan: 'Planning',
  preview: 'Preview',
  record: 'Recording',
  export: 'Export',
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
      className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="job-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          {kindLabel[job.kind]} · {job.status}
        </h2>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-neutral-400">{percent}%</span>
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
          className="h-2 overflow-hidden rounded-full bg-neutral-800"
        >
          <div
            className="h-full rounded-full bg-[#65d6e8] transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <div
        aria-live="polite"
        aria-label="Run log"
        className="grid min-w-0 grid-cols-1 gap-1 font-mono text-xs text-neutral-400"
      >
        {logLines.length === 0 && <p className="text-neutral-400">Waiting for output…</p>}
        {logLines.map((line, index) => (
          <p key={index} className="truncate">
            {line}
          </p>
        ))}
        {job.error && (
          <p role="alert" className="text-red-400">
            {job.error}
          </p>
        )}
      </div>
    </section>
  );
}
