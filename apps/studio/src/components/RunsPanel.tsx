import type { RecoveryAction } from '@journey/core';
import type { RunSummary } from '@shared/types';

const secondaryButton =
  'inline-flex min-h-7 items-center rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40';

/**
 * Recorded runs: play an existing video, re-export it in the currently
 * selected format, or act on a structured failure. Retry is shown only when
 * the failure record allows it; an ambiguous target or an uncertain dispatch
 * shows the reason instead, with actions that open the project for a fix.
 */
export function RunsPanel({
  runs,
  exportFormat,
  busy,
  onExportFormat,
  onRefresh,
  onPlay,
  onExport,
  onRetry,
  onOpenProject,
  onReplan,
}: {
  runs: RunSummary[];
  exportFormat: 'mp4' | 'webm' | 'gif';
  busy: boolean;
  onExportFormat: (format: 'mp4' | 'webm' | 'gif') => void;
  onRefresh: () => void;
  onPlay: (run: RunSummary) => void;
  onExport: (runId: string) => void;
  onRetry: (runId: string) => void;
  onOpenProject: (runId: string, stepIndex?: number) => void;
  onReplan: (runId: string) => void;
}) {
  return (
    <section
      aria-labelledby="runs-heading"
      className="grid min-w-0 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="runs-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Recent runs
        </h2>
        <div className="flex items-center gap-2">
          <label className="text-xs text-neutral-400" htmlFor="export-format">
            Export
          </label>
          <select
            id="export-format"
            value={exportFormat}
            onChange={(event) => onExportFormat(event.target.value as 'mp4' | 'webm' | 'gif')}
            className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-300"
          >
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
            <option value="gif">GIF</option>
          </select>
          <button
            type="button"
            className="text-xs text-neutral-400 hover:text-neutral-200"
            onClick={onRefresh}
          >
            Refresh
          </button>
        </div>
      </div>
      {runs.length === 0 ? (
        <p className="text-sm text-neutral-400">
          No runs recorded yet. Record a demonstration and it appears here.
        </p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {runs.map((run) => (
            <li
              key={run.id}
              className="grid min-w-0 gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">
                  {run.id}
                </span>
                <span className="shrink-0 text-xs text-neutral-400">
                  {run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : run.status}
                </span>
                <button
                  type="button"
                  aria-label={`Play run ${run.id}`}
                  className={secondaryButton}
                  disabled={!run.video}
                  onClick={() => onPlay(run)}
                >
                  Play
                </button>
                <button
                  type="button"
                  aria-label={`Export run ${run.id}`}
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => onExport(run.id)}
                >
                  Export
                </button>
              </div>
              {run.failure && run.recovery && (
                <RunFailureDetails
                  run={run}
                  busy={busy}
                  onRetry={onRetry}
                  onExport={onExport}
                  onOpenProject={onOpenProject}
                  onReplan={onReplan}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RunFailureDetails({
  run,
  busy,
  onRetry,
  onExport,
  onOpenProject,
  onReplan,
}: {
  run: RunSummary;
  busy: boolean;
  onRetry: (runId: string) => void;
  onExport: (runId: string) => void;
  onOpenProject: (runId: string, stepIndex?: number) => void;
  onReplan: (runId: string) => void;
}) {
  const failure = run.failure;
  const recovery = run.recovery;
  if (!failure || !recovery) return null;
  const option = (action: RecoveryAction) =>
    recovery.options.find((candidate) => candidate.action === action);
  const retry = option('retry');
  const reexport = option('re-export');
  const selectTarget = option('select-target');
  const editStep = option('edit-step');
  const replan = option('replan');
  const openProject = option('open-project');
  const retryBlocked = recovery.blocked.find((block) => block.action === 'retry');
  return (
    <div
      role="group"
      aria-label={`Failure details for run ${run.id}`}
      className="grid min-w-0 gap-2 rounded border border-red-900/60 bg-red-950/20 px-2.5 py-2 text-xs"
    >
      <p className="break-words text-red-300">
        <span className="font-mono">{failure.code}</span> · {failure.stage}
        {failure.step && (
          <>
            {' '}
            · step {failure.step.index + 1} ({failure.step.id}) {failure.step.action}
            {failure.step.target ? ` on ${failure.step.target}` : ''}
          </>
        )}
      </p>
      <p className="break-words text-neutral-200">{failure.message}</p>
      {failure.dispatchUncertain && (
        <p className="text-amber-300">
          The last action may already have reached the page. Check the application state before
          running again.
        </p>
      )}
      {selectTarget?.candidates && (
        <div className="grid gap-1">
          <p className="text-neutral-300">
            {selectTarget.reason} Edit the step target to choose one.
          </p>
          <ul aria-label="Matching controls" className="list-disc pl-4 text-neutral-300">
            {selectTarget.candidates.map((candidate, index) => (
              <li key={index} className="break-words">
                {candidate}
              </li>
            ))}
          </ul>
        </div>
      )}
      {retryBlocked && <p className="text-neutral-400">Retry is off: {retryBlocked.reason}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {retry && (
          <button
            type="button"
            aria-label={`Retry run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => onRetry(run.id)}
          >
            {retry.label}
          </button>
        )}
        {reexport && (
          <button
            type="button"
            aria-label={`Re-export run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => onExport(run.id)}
          >
            {reexport.label}
          </button>
        )}
        {editStep && (
          <button
            type="button"
            aria-label={`Edit failed step of run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => onOpenProject(run.id, failure.step?.index)}
          >
            {editStep.label}
          </button>
        )}
        {replan && (
          <button
            type="button"
            aria-label={`Re-plan run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => onReplan(run.id)}
          >
            {replan.label}
          </button>
        )}
        {openProject && (
          <button
            type="button"
            aria-label={`Open project of run ${run.id}`}
            className={secondaryButton}
            onClick={() => onOpenProject(run.id)}
          >
            {openProject.label}
          </button>
        )}
      </div>
    </div>
  );
}
