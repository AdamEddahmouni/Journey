import type { RecoveryAction } from '@journey/core';
import type { RetryRunRequest, RunSummary } from '@shared/types';
import { useState } from 'react';

const secondaryButton =
  'inline-flex min-h-7 items-center rounded border border-line-strong px-2 py-0.5 text-xs hover:border-line-hover disabled:opacity-40';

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
  onRetry: (runId: string, options?: RetryRunRequest) => void;
  onOpenProject: (runId: string, stepIndex?: number) => void;
  onReplan: (runId: string) => void;
}) {
  return (
    <section
      aria-labelledby="runs-heading"
      className="grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="runs-heading" className="text-sm font-semibold uppercase tracking-wide text-muted">
          Recent runs
        </h2>
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted" htmlFor="export-format">
            Export
          </label>
          <select
            id="export-format"
            value={exportFormat}
            onChange={(event) => onExportFormat(event.target.value as 'mp4' | 'webm' | 'gif')}
            className="rounded border border-line-strong bg-input px-1.5 py-0.5 text-xs text-secondary"
          >
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
            <option value="gif">GIF</option>
          </select>
          <button
            type="button"
            className="text-xs text-muted hover:text-strong"
            onClick={onRefresh}
          >
            Refresh
          </button>
        </div>
      </div>
      {runs.length === 0 ? (
        <p className="text-sm text-muted">
          No runs recorded yet. Record a demonstration and it appears here.
        </p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {runs.map((run) => (
            <li
              key={run.id}
              className="grid min-w-0 gap-2 rounded-md border border-line px-3 py-2 text-sm"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">
                  {run.id}
                </span>
                <span className="shrink-0 text-xs text-muted">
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
                {!run.failure && run.source !== 'desktop' && (
                  <button
                    type="button"
                    aria-label={`Open project of run ${run.id}`}
                    className={secondaryButton}
                    onClick={() => onOpenProject(run.id)}
                  >
                    Project
                  </button>
                )}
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
  onRetry: (runId: string, options?: RetryRunRequest) => void;
  onExport: (runId: string) => void;
  onOpenProject: (runId: string, stepIndex?: number) => void;
  onReplan: (runId: string) => void;
}) {
  const failure = run.failure;
  const recovery = run.recovery;
  const [confirmingFreshReplay, setConfirmingFreshReplay] = useState(false);
  const [renewConsequential, setRenewConsequential] = useState(false);
  if (!failure || !recovery) return null;
  const option = (action: RecoveryAction) =>
    recovery.options.find((candidate) => candidate.action === action);
  const retry = option('retry');
  const freshReplay = option('fresh-replay');
  const reexport = option('re-export');
  const selectTarget = option('select-target');
  const editStep = option('edit-step');
  const replan = option('replan');
  const openProject = option('open-project');
  const retryBlocked = recovery.blocked.find((block) => block.action === 'retry');
  const recording = run.recording;
  return (
    <div
      role="group"
      aria-label={`Failure details for run ${run.id}`}
      className="grid min-w-0 gap-2 rounded border border-danger-border bg-danger-soft px-2.5 py-2 text-xs"
    >
      <p className="break-words text-danger">
        <span className="font-mono">{failure.code}</span> · {failure.stage}
        {failure.step && (
          <>
            {' '}
            · step {failure.step.index + 1} ({failure.step.id}) {failure.step.action}
            {failure.step.target ? ` on ${failure.step.target}` : ''}
          </>
        )}
      </p>
      <p className="break-words text-ink">{failure.message}</p>
      {failure.dispatchUncertain && (
        <p className="text-warning">
          The last action may already have reached the page. Check the application state before
          running again.
        </p>
      )}
      {recording?.sensitivePermissions.allowConsequentialActions && !confirmingFreshReplay && (
        <div className="grid gap-1">
          <p className="text-warning">
            Consequential-action permission is not inherited. Enable it again only with an explicit
            renewed confirmation.
          </p>
          {retry && (
            <label className="flex items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={renewConsequential}
                onChange={(event) => setRenewConsequential(event.target.checked)}
                aria-label={`Renew consequential action permission for run ${run.id}`}
              />
              Allow purchase/delete actions for this replay
            </label>
          )}
        </div>
      )}
      {freshReplay && !confirmingFreshReplay && (
        <p className="text-warning">
          Earlier completed steps may have changed the application. A fresh replay will run those
          steps again and needs your confirmation.
        </p>
      )}
      {freshReplay && confirmingFreshReplay && (
        <div
          role="group"
          aria-label={`Confirm fresh replay for run ${run.id}`}
          className="grid gap-1 rounded border border-warning-border bg-warning-soft px-2 py-1.5"
        >
          <p className="text-warning">{freshReplay.reason}</p>
          {recording && (
            <p className="text-muted">
              Keeps theme {recording.theme}, pace {recording.pace}, {recording.viewport.width}×
              {recording.viewport.height} at {recording.deviceScaleFactor}x scale, and{' '}
              {recording.output.skipExport ? 'capture-only output' : 'video export'}.
            </p>
          )}
          {recording?.sensitivePermissions.allowConsequentialActions && (
            <>
              <p className="text-warning">
                Consequential actions stay off unless you renew permission for this replay.
              </p>
              <label className="flex items-center gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  checked={renewConsequential}
                  onChange={(event) => setRenewConsequential(event.target.checked)}
                  aria-label={`Renew consequential action permission for run ${run.id}`}
                />
                Allow purchase/delete actions for this replay
              </label>
            </>
          )}
          {recording?.sensitivePermissions.allowRequests && (
            <p className="text-warning">
              The original request allowlist is not carried forward. Re-record if those requests are
              still needed.
            </p>
          )}
          {recording?.sensitivePermissions.storageState && (
            <p className="text-warning">
              The original saved session state is not carried forward. Sign in or provide session
              state again.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label={`Confirm fresh replay of run ${run.id}`}
              className={secondaryButton}
              disabled={busy}
              onClick={() => {
                setConfirmingFreshReplay(false);
                setRenewConsequential(false);
                onRetry(run.id, {
                  confirmFreshReplay: true,
                  ...(renewConsequential
                    ? { allowConsequentialActions: true, confirmRenewedPermissions: true }
                    : {}),
                });
              }}
            >
              Confirm fresh replay
            </button>
            <button
              type="button"
              aria-label={`Cancel fresh replay of run ${run.id}`}
              className={secondaryButton}
              onClick={() => {
                setConfirmingFreshReplay(false);
                setRenewConsequential(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {selectTarget?.candidates && (
        <div className="grid gap-1">
          <p className="text-secondary">
            {selectTarget.reason} Edit the step target to choose one.
          </p>
          <ul aria-label="Matching controls" className="list-disc pl-4 text-secondary">
            {selectTarget.candidates.map((candidate, index) => (
              <li key={index} className="break-words">
                {candidate}
              </li>
            ))}
          </ul>
        </div>
      )}
      {retryBlocked && <p className="text-muted">Retry is off: {retryBlocked.reason}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {retry && (
          <button
            type="button"
            aria-label={`Retry run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => {
              const renew = renewConsequential;
              setRenewConsequential(false);
              onRetry(
                run.id,
                renew
                  ? { allowConsequentialActions: true, confirmRenewedPermissions: true }
                  : undefined,
              );
            }}
          >
            {retry.label}
          </button>
        )}
        {freshReplay && !confirmingFreshReplay && (
          <button
            type="button"
            aria-label={`Start fresh replay of run ${run.id}`}
            className={secondaryButton}
            disabled={busy}
            onClick={() => setConfirmingFreshReplay(true)}
          >
            {freshReplay.label}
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
