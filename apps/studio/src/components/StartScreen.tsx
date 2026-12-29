import type { HealthCapabilities, JobSummary, RunSummary } from '@shared/types';
import { ApplicationMap } from '@/components/ApplicationMap';
import { ProjectsPanel } from '@/components/ProjectsPanel';
import type { MapSnapshot } from '@/lib/app-map';

const cardClass =
  'grid min-w-0 content-start gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5';
const primaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-white disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'min-h-9 w-full rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

const jobLabel: Record<JobSummary['kind'], string> = {
  plan: 'Planning',
  preview: 'Preview',
  record: 'Recording',
  export: 'Export',
};

/**
 * First-run launch choices shown while no project is open. Keeps the four
 * entry points in one place and shows local capability warnings before a job
 * is started. Saved projects remain local data owned by ProjectsPanel.
 */
export function StartScreen({
  url,
  onUrlChange,
  onRecordUrl,
  onPlanUrl,
  capabilities,
  busy,
  loadingSignal,
  onTrySignal,
  onImport,
  refreshKey,
  onOpenProject,
  onDeletedProject,
  runningJob,
  onResumeJob,
  recoverableRuns,
  onResumeRun,
  planningUrl,
  discovery,
  excluded,
  onDiscovery,
  onToggleExcluded,
}: {
  url: string;
  onUrlChange: (value: string) => void;
  onRecordUrl: () => void;
  onPlanUrl: () => void;
  capabilities: HealthCapabilities | null;
  busy: boolean;
  loadingSignal: boolean;
  onTrySignal: () => void;
  onImport: () => void;
  refreshKey: number;
  onOpenProject: (projectId: string) => void;
  onDeletedProject: (projectId: string) => void;
  runningJob: JobSummary | null;
  onResumeJob: (job: JobSummary) => void;
  recoverableRuns: RunSummary[];
  onResumeRun: (runId: string) => void;
  planningUrl: string;
  discovery: MapSnapshot | null;
  excluded: ReadonlySet<string>;
  onDiscovery: (url: string, discovery: MapSnapshot) => void;
  onToggleExcluded: (identity: string) => void;
}) {
  const warnings: Array<{ id: string; text: string }> = [];
  if (capabilities && !capabilities.recording.ready) {
    warnings.push({
      id: 'recording',
      text: `Recording: ${capabilities.recording.detail} ${capabilities.recording.hint}`,
    });
  }
  if (capabilities && !capabilities.export.ready) {
    warnings.push({
      id: 'export',
      text: `Video export: ${capabilities.export.detail} ${capabilities.export.hint}`,
    });
  }
  const canRecord = capabilities ? capabilities.recording.ready && capabilities.export.ready : true;

  return (
    <section aria-labelledby="start-heading" className="grid min-w-0 gap-4">
      <div className="grid gap-1">
        <h2
          id="start-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Start a demonstration
        </h2>
        <p className="text-sm text-neutral-300">
          Open an existing project, try the bundled Signal sample, or record an application from a
          URL.
        </p>
      </div>

      {warnings.length > 0 && (
        <div
          role="status"
          aria-labelledby="capability-warning-heading"
          className="grid gap-2 rounded-md border border-amber-900/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-200"
        >
          <h3 id="capability-warning-heading" className="font-semibold">
            Environment warnings
          </h3>
          <ul className="grid list-disc gap-1 pl-5">
            {warnings.map((warning) => (
              <li key={warning.id}>{warning.text}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <article aria-labelledby="start-url-heading" className={cardClass}>
          <div className="grid gap-1">
            <h3 id="start-url-heading" className="text-base font-semibold text-neutral-100">
              Record from URL
            </h3>
            <p className="text-sm text-neutral-300">
              Enter an application URL. Journey plans a short tour, then records it with the current
              theme and pace.
            </p>
          </div>
          <label className="grid gap-2 text-sm font-medium">
            URL
            <input
              type="url"
              className={fieldClass}
              placeholder="http://localhost:3000"
              value={url}
              onChange={(event) => onUrlChange(event.target.value)}
              aria-describedby={canRecord ? undefined : 'record-url-warning'}
            />
          </label>
          <div className="grid gap-1">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryButton}
                disabled={busy || loadingSignal || !url.trim() || !canRecord}
                onClick={onRecordUrl}
              >
                {busy ? 'Working…' : 'Record URL'}
              </button>
              <button
                type="button"
                className={secondaryButton}
                disabled={busy || loadingSignal || !url.trim()}
                onClick={onPlanUrl}
              >
                Discover &amp; plan
              </button>
            </div>
            {!canRecord && capabilities && (
              <p id="record-url-warning" className="text-xs text-amber-200">
                Recording needs the missing tools listed above. You can still load a project and
                edit it.
              </p>
            )}
          </div>
        </article>

        <article aria-labelledby="start-signal-heading" className={cardClass}>
          <div className="grid gap-1">
            <h3 id="start-signal-heading" className="text-base font-semibold text-neutral-100">
              Try Signal
            </h3>
            <p className="text-sm text-neutral-300">
              Load the bundled Signal dashboard and its ready project. It needs no URL or external
              network.
            </p>
          </div>
          <div>
            <button
              type="button"
              className={secondaryButton}
              disabled={busy || loadingSignal}
              onClick={onTrySignal}
            >
              {loadingSignal ? 'Loading Signal…' : 'Try Signal'}
            </button>
          </div>
        </article>

        <article aria-labelledby="start-open-heading" className={cardClass}>
          <div className="grid gap-1">
            <h3 id="start-open-heading" className="text-base font-semibold text-neutral-100">
              Open a project
            </h3>
            <p className="text-sm text-neutral-300">
              Choose a project JSON file, open a saved project, or open an agent session below.
            </p>
          </div>
          <div>
            <button type="button" className={secondaryButton} disabled={busy} onClick={onImport}>
              Choose project file
            </button>
          </div>
          <div className="grid gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-400">
              Saved projects
            </h4>
            <ProjectsPanel
              refreshKey={refreshKey}
              onOpen={onOpenProject}
              onDeleted={onDeletedProject}
            />
          </div>
        </article>

        <article aria-labelledby="start-resume-heading" className={cardClass}>
          <div className="grid gap-1">
            <h3 id="start-resume-heading" className="text-base font-semibold text-neutral-100">
              Resume run
            </h3>
            <p className="text-sm text-neutral-300">
              Reconnect to a job still running on this Studio server, or finish exporting a run
              whose capture completed.
            </p>
          </div>
          {runningJob && (
            <div className="grid gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm">
              <p className="text-neutral-200">
                {jobLabel[runningJob.kind]} is still running
                {runningJob.message ? `: ${runningJob.message}` : '.'}
              </p>
              <div>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => onResumeJob(runningJob)}
                >
                  Resume run
                </button>
              </div>
            </div>
          )}
          {recoverableRuns.length > 0 && (
            <ul className="grid gap-2">
              {recoverableRuns.map((run) => (
                <li
                  key={run.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">
                    {run.id}
                  </span>
                  <span className="shrink-0 text-xs text-neutral-400">
                    {run.status === 'captured' ? 'capture only' : 'export stopped'}
                  </span>
                  <button
                    type="button"
                    aria-label={`Resume run ${run.id}`}
                    className={secondaryButton}
                    disabled={busy}
                    onClick={() => onResumeRun(run.id)}
                  >
                    Resume export
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!runningJob && recoverableRuns.length === 0 && (
            <p className="text-sm text-neutral-400">
              No run is waiting to resume. An active job or a capture-only run appears here.
            </p>
          )}
        </article>
      </div>

      <article className={cardClass}>
        <ApplicationMap
          url={planningUrl}
          discovery={discovery}
          onDiscovery={(result) => onDiscovery(planningUrl, result)}
          steps={[]}
          excluded={excluded}
          onToggleExcluded={onToggleExcluded}
          onAddStep={() => {}}
          notes={[]}
          canAddSteps={false}
        />
      </article>
    </section>
  );
}
