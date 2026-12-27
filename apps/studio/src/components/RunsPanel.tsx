import type { RunSummary } from '@shared/types';

/**
 * Recorded runs: play an existing video, or re-export it in the currently
 * selected format. Read-only over the runs directory.
 */
export function RunsPanel({
  runs,
  exportFormat,
  busy,
  onExportFormat,
  onRefresh,
  onPlay,
  onExport,
  onPreviewDraft,
}: {
  runs: RunSummary[];
  exportFormat: 'mp4' | 'webm' | 'gif';
  busy: boolean;
  onExportFormat: (format: 'mp4' | 'webm' | 'gif') => void;
  onRefresh: () => void;
  onPlay: (run: RunSummary) => void;
  onExport: (runId: string) => void;
  onPreviewDraft?: (runId: string) => void;
}) {
  return (
    <section
      aria-labelledby="runs-heading"
      className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5"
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
            className="min-h-6 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-300"
          >
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
            <option value="gif">GIF</option>
          </select>
          <button
            type="button"
            className="inline-flex min-h-6 items-center text-xs text-neutral-400 hover:text-neutral-200"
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
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">
                {run.id}
              </span>
              {run.browserEngine && (
                <span
                  className={`shrink-0 text-[11px] ${
                    run.browserEngine === 'blood' ? 'text-amber-300' : 'text-neutral-400'
                  }`}
                  title={
                    run.browserEngineProbeSupported === undefined &&
                    run.browserEngineProbeOutcome === undefined
                      ? 'Browser engine that captured this run'
                      : `Capability probe: ${run.browserEngineProbeOutcome ?? (run.browserEngineProbeSupported ? 'supported' : 'not passed')}`
                  }
                >
                  {run.browserEngine === 'blood' ? 'Blood (experimental)' : 'Chromium'}
                </span>
              )}
              <span className="shrink-0 text-xs text-neutral-400">
                {run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : run.status}
              </span>
              <button
                type="button"
                aria-label={`Play run ${run.id}`}
                className="inline-flex min-h-7 items-center rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40"
                disabled={!run.video}
                onClick={() => onPlay(run)}
              >
                Play
              </button>
              {onPreviewDraft && (
                <button
                  type="button"
                  aria-label={`Preview draft of run ${run.id}`}
                  title="Fast draft preview from stored frames; no browser recording"
                  className="inline-flex min-h-7 items-center rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40"
                  disabled={busy}
                  onClick={() => onPreviewDraft(run.id)}
                >
                  Draft
                </button>
              )}
              <button
                type="button"
                aria-label={`Export run ${run.id}`}
                className="inline-flex min-h-7 items-center rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40"
                disabled={busy}
                onClick={() => onExport(run.id)}
              >
                Export
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
