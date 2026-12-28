import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ExportResponse,
  JobResult,
  JobSummary,
  PresentationDiagnosticsResponse,
  PresentationVariantInfo,
  PresentationVariantsResponse,
} from '@shared/types';
import { api, postJson } from '@/lib/api';
import {
  evaluationBanner,
  evidenceEntries,
  formatTimestamp,
  recaptureGuidance,
  variantSettingRows,
  variantSummary,
} from '@/lib/presentation-lab';

const buttonClass =
  'inline-flex min-h-6 items-center justify-center rounded-md border border-neutral-700 px-3 py-1 text-xs font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const selectClass =
  'min-h-6 w-full min-w-0 rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-sm text-neutral-100';

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function severityClass(severity: string): string {
  if (severity === 'error') return 'rounded bg-red-950/60 px-1.5 py-0.5 font-medium text-red-300';
  if (severity === 'warning')
    return 'rounded bg-amber-950/60 px-1.5 py-0.5 font-medium text-amber-300';
  return 'rounded bg-sky-950/60 px-1.5 py-0.5 font-medium text-sky-300';
}

interface VariantAction {
  mode: 'preview' | 'export';
  variant: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  message?: string;
  result?: JobResult;
  videoSrc?: string;
}

interface CompareRow {
  variant: PresentationVariantInfo;
  response?: PresentationDiagnosticsResponse;
  error?: string;
}

/**
 * Presentation lab for the shown run: core presentation diagnostics with
 * explicit evidence coverage, plus the built-in presentation variants from the
 * same core presets the CLI uses. A partial evaluation is never presented as
 * a clean result, and previews never touch the canonical run artifacts.
 */
export function RunIntelligencePanel({
  runId,
  scenes,
  busy,
  onNavigateScene,
  onRunUpdated,
}: {
  runId: string;
  /** Scene names in the open editor project; enables jump-to-scene buttons. */
  scenes: string[];
  busy?: boolean;
  onNavigateScene?: (scene: string) => void;
  /** Called after a canonical export completes so the app refreshes run lists. */
  onRunUpdated?: () => void;
}) {
  const [variants, setVariants] = useState<PresentationVariantInfo[] | null>(null);
  const [variantsError, setVariantsError] = useState<string | null>(null);
  const [variantId, setVariantId] = useState('');
  const [diagnostics, setDiagnostics] = useState<PresentationDiagnosticsResponse | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [action, setAction] = useState<VariantAction | null>(null);
  const [compare, setCompare] = useState<CompareRow[] | null>(null);
  const [comparing, setComparing] = useState(false);
  const diagEpoch = useRef(0);
  const actionEpoch = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const epoch = actionEpoch;
    void api<PresentationVariantsResponse>(
      `/api/presentation-variants?runId=${encodeURIComponent(runId)}`,
    )
      .then((payload) => {
        if (!cancelled) setVariants(payload.variants);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setVariants([]);
          setVariantsError(errorMessage(cause));
        }
      });
    return () => {
      cancelled = true;
      // Invalidate an in-flight preview/export poll when the run changes or the panel unmounts.
      epoch.current += 1;
    };
  }, [runId]);

  const loadDiagnostics = useCallback(
    async (variant: string) => {
      const request = ++diagEpoch.current;
      setDiagLoading(true);
      setDiagnostics(null);
      setDiagError(null);
      try {
        const query = variant === '' ? '' : `?variant=${encodeURIComponent(variant)}`;
        const payload = await api<PresentationDiagnosticsResponse>(
          `/api/runs/${encodeURIComponent(runId)}/diagnostics${query}`,
        );
        if (request === diagEpoch.current) setDiagnostics(payload);
      } catch (cause) {
        if (request === diagEpoch.current) {
          setDiagnostics(null);
          setDiagError(errorMessage(cause));
        }
      } finally {
        if (request === diagEpoch.current) setDiagLoading(false);
      }
    },
    [runId],
  );

  useEffect(() => {
    void loadDiagnostics(variantId);
  }, [loadDiagnostics, variantId]);

  const runVariant = async (variant: string, mode: 'preview' | 'export') => {
    const request = ++actionEpoch.current;
    setAction({ mode, variant, status: 'running' });
    try {
      const response = await postJson<ExportResponse>(
        `/api/runs/${encodeURIComponent(runId)}/export`,
        { variant, ...(mode === 'preview' ? { preview: true } : {}) },
      );
      for (let attempt = 0; attempt < 900; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (request !== actionEpoch.current) return;
        const job = await api<JobSummary>(`/api/jobs/${encodeURIComponent(response.jobId)}`);
        if (job.status === 'running') continue;
        if (job.status === 'completed' && job.result) {
          const videoSrc = job.result.previewUrl
            ? `${job.result.previewUrl}?t=${Date.now()}`
            : `/api/runs/${encodeURIComponent(runId)}/video?t=${Date.now()}`;
          if (request === actionEpoch.current) {
            setAction({ mode, variant, status: 'completed', result: job.result, videoSrc });
          }
          if (mode === 'export' && !job.result.preview) onRunUpdated?.();
          return;
        }
        if (request === actionEpoch.current) {
          setAction({
            mode,
            variant,
            status: job.status === 'cancelled' ? 'cancelled' : 'failed',
            message:
              job.error ?? (job.status === 'cancelled' ? 'Export cancelled.' : 'Export failed.'),
          });
        }
        return;
      }
      if (request === actionEpoch.current) {
        setAction({ mode, variant, status: 'failed', message: 'Export did not finish in time.' });
      }
    } catch (cause) {
      if (request === actionEpoch.current) {
        setAction({ mode, variant, status: 'failed', message: errorMessage(cause) });
      }
    }
  };

  const compareVariants = async () => {
    if (!variants || variants.length === 0) return;
    setComparing(true);
    setCompare(null);
    try {
      const rows = await Promise.all(
        variants.map(async (variant): Promise<CompareRow> => {
          try {
            const response = await api<PresentationDiagnosticsResponse>(
              `/api/runs/${encodeURIComponent(runId)}/diagnostics?variant=${encodeURIComponent(variant.id)}`,
            );
            return { variant, response };
          } catch (cause) {
            return { variant, error: errorMessage(cause) };
          }
        }),
      );
      setCompare(rows);
    } finally {
      setComparing(false);
    }
  };

  const selectedVariant = variants?.find((entry) => entry.id === variantId) ?? null;
  const guidance = selectedVariant ? recaptureGuidance(selectedVariant) : null;
  const banner = diagnostics ? evaluationBanner(diagnostics.report) : null;
  const actionRunning = action?.status === 'running';
  const bannerClass =
    banner?.tone === 'clean'
      ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-100'
      : banner?.tone === 'partial'
        ? 'border-amber-700/70 bg-amber-950/30 text-amber-100'
        : 'border-sky-800/70 bg-sky-950/30 text-sky-100';

  return (
    <section
      aria-labelledby="presentation-lab-heading"
      className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="presentation-lab-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Presentation lab
        </h2>
        <span className="min-w-0 break-all text-xs text-neutral-400">Run {runId}</span>
      </div>

      {variantsError && (
        <p
          role="alert"
          className="break-words rounded-md border border-amber-900/60 bg-amber-950/20 px-3 py-2 text-xs text-amber-200"
        >
          Presentation variants are unavailable: {variantsError}
        </p>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="grid min-w-0 content-start gap-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-300">
            Diagnostics
          </h3>
          <div className="grid min-w-0 gap-1">
            <label htmlFor="presentation-lab-variant" className="text-xs text-neutral-400">
              Presentation variant for diagnostics
            </label>
            <select
              id="presentation-lab-variant"
              className={selectClass}
              value={variantId}
              disabled={variants === null}
              onChange={(event) => setVariantId(event.target.value)}
            >
              <option value="">Stored project settings (no variant)</option>
              {(variants ?? []).map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {variant.label}
                </option>
              ))}
            </select>
          </div>

          {diagLoading && (
            <p role="status" className="text-xs text-neutral-400">
              Evaluating presentation diagnostics…
            </p>
          )}
          {diagError && (
            <p
              role="alert"
              className="break-words rounded-md border border-amber-900/60 bg-amber-950/20 px-3 py-2 text-xs text-amber-200"
            >
              {diagError}
            </p>
          )}

          {diagnostics && banner && (
            <>
              <div
                role="status"
                data-evaluation={banner.evaluation}
                className={`min-w-0 rounded-md border px-3 py-2 text-xs ${bannerClass}`}
              >
                <p className="font-medium">{banner.title}</p>
                <p className="mt-0.5 break-words">{banner.detail}</p>
              </div>
              <p className="break-words text-[11px] text-neutral-400">
                Evidence: timeline {diagnostics.report.data.timeline ? 'loaded' : 'missing'} ·
                frames {diagnostics.report.data.frames ? 'loaded' : 'missing'} · viewport{' '}
                {diagnostics.report.data.sourceViewport
                  ? `${diagnostics.report.data.sourceViewport.width}×${diagnostics.report.data.sourceViewport.height}`
                  : 'unknown'}
                {diagnostics.report.data.sourceViewportOrigin
                  ? ` (${diagnostics.report.data.sourceViewportOrigin})`
                  : ''}
              </p>

              {diagnostics.evidenceNotes.length > 0 && (
                <ul aria-label="Evidence notes" className="grid gap-1 text-xs text-amber-200">
                  {diagnostics.evidenceNotes.map((note) => (
                    <li key={note} className="break-words">
                      {note}
                    </li>
                  ))}
                </ul>
              )}

              {diagnostics.report.notEvaluated.length > 0 && (
                <div className="min-w-0">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-amber-200/90">
                    Not evaluated
                  </h4>
                  <ul
                    aria-label="Checks not evaluated"
                    className="mt-1 grid gap-1 text-xs text-amber-100/90"
                  >
                    {diagnostics.report.notEvaluated.map((entry) => (
                      <li key={entry.check} className="break-words">
                        <span className="font-mono text-neutral-200">{entry.check}</span> —{' '}
                        {entry.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {diagnostics.report.diagnostics.length > 0 && (
                <ul aria-label="Presentation findings" className="grid min-w-0 gap-2">
                  {diagnostics.report.diagnostics.map((item) => (
                    <li
                      key={item.id}
                      className="min-w-0 rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={severityClass(item.severity)}>{item.severity}</span>
                        <span className="break-all font-medium text-neutral-200">{item.kind}</span>
                        <span className="text-neutral-400">{item.classification}</span>
                      </div>
                      <p className="mt-1 break-words text-neutral-200">{item.message}</p>
                      <p className="mt-1 break-words text-neutral-400">
                        Scene: {item.scene ?? '—'} · {formatTimestamp(item.timestampMs)}
                        {item.stepId ? ` · step ${item.stepId}` : ''}
                      </p>
                      <dl className="mt-1 grid grid-cols-[minmax(4.5rem,auto)_1fr] gap-x-2 gap-y-0.5">
                        {evidenceEntries(item.evidence).map((entry) => (
                          <div key={entry.key} className="contents">
                            <dt className="break-words text-neutral-400">{entry.key}</dt>
                            <dd className="min-w-0 break-words text-neutral-300">{entry.value}</dd>
                          </div>
                        ))}
                      </dl>
                      <p className="mt-1 break-words text-emerald-200/90">
                        Fix: {item.correctiveAction}
                      </p>
                      {item.scene && scenes.includes(item.scene) && onNavigateScene && (
                        <button
                          type="button"
                          className={`${buttonClass} mt-2`}
                          onClick={() => onNavigateScene(item.scene as string)}
                        >
                          Show scene in timeline
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        <div className="grid min-w-0 content-start gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-300">
              Presentation variant
            </h3>
            {variants !== null && variants.length > 0 && (
              <button
                type="button"
                className={buttonClass}
                disabled={comparing || diagLoading}
                onClick={() => void compareVariants()}
              >
                {comparing ? 'Comparing…' : 'Compare variants'}
              </button>
            )}
          </div>

          {selectedVariant ? (
            <>
              <p className="break-words text-xs text-neutral-300">{selectedVariant.description}</p>
              <dl
                aria-label="Applied variant settings"
                className="grid grid-cols-[minmax(5.5rem,auto)_1fr] gap-x-3 gap-y-1 text-xs"
              >
                {variantSettingRows(selectedVariant).map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-neutral-400">{row.label}</dt>
                    <dd className="min-w-0 break-words text-neutral-100">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div
                className="grid min-w-0 gap-1 text-xs text-neutral-300"
                data-recapture={guidance?.portrait ? 'readability-unsupported' : 'not-required'}
              >
                <p className={guidance?.tone === 'warning' ? 'break-words text-amber-200' : ''}>
                  {guidance?.text ??
                    'Recapture required: No — the variant re-renders the stored frames.'}
                </p>
                {selectedVariant.limitations.length > 0 && (
                  <>
                    <p className="mt-1 text-neutral-400">
                      Not fully applied (descriptive intent only):
                    </p>
                    <ul aria-label="Variant limitations" className="grid gap-1">
                      {selectedVariant.limitations.map((limitation) => (
                        <li key={limitation.control} className="break-words">
                          <span className="font-mono text-neutral-200">{limitation.control}</span> (
                          {limitation.status}) — {limitation.note}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClass}
                  disabled={actionRunning || busy === true}
                  title="Render this variant from stored frames as a preview artifact"
                  onClick={() => void runVariant(selectedVariant.id, 'preview')}
                >
                  Preview variant
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={actionRunning || busy === true}
                  title="Export this variant; draft-quality variants stay preview artifacts in Studio"
                  onClick={() => void runVariant(selectedVariant.id, 'export')}
                >
                  Export variant
                </button>
              </div>
            </>
          ) : (
            <p className="text-xs text-neutral-400">
              Select a variant to inspect its applied settings, preview it, export it, or compare
              all variants. Diagnostics use the stored project settings until you choose one.
            </p>
          )}

          {action && (
            <div
              role="status"
              className="min-w-0 rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-xs text-neutral-300"
            >
              {action.status === 'running' && (
                <p>
                  Rendering {action.variant} {action.mode === 'preview' ? 'preview' : 'export'}…
                </p>
              )}
              {action.status === 'completed' && action.result && (
                <>
                  <p className="break-words text-neutral-100">
                    {action.result.preview
                      ? 'Preview ready — canonical export unchanged.'
                      : 'Export complete.'}{' '}
                    {action.result.output
                      ? `${action.result.output.width}×${action.result.output.height} · ${action.result.output.fps} fps`
                      : ''}{' '}
                    {action.result.quality ? `· ${action.result.quality} quality` : ''}
                  </p>
                  {action.mode === 'export' && action.result.preview && (
                    <p className="mt-1 break-words">
                      Studio keeps draft-quality exports as preview artifacts; canonical exports use
                      balanced or high quality.
                    </p>
                  )}
                  {action.videoSrc && (
                    <video
                      className="mt-2 w-full rounded-md border border-neutral-800"
                      controls
                      src={action.videoSrc}
                      aria-label="Variant render"
                    />
                  )}
                </>
              )}
              {(action.status === 'failed' || action.status === 'cancelled') && (
                <p className="break-words text-red-300">
                  {action.message ??
                    (action.status === 'cancelled' ? 'Export cancelled.' : 'Export failed.')}
                </p>
              )}
            </div>
          )}

          {compare && (
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full min-w-0 border-collapse text-left text-xs">
                <caption className="pb-1 text-left text-neutral-400">
                  All variants for this run. No recapture; each is re-rendered from the stored
                  frames and evaluated individually.
                </caption>
                <thead>
                  <tr className="border-b border-neutral-800 text-neutral-400">
                    <th scope="col" className="py-1 pr-2">
                      Variant
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      Settings
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      Diagnostics
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {compare.map((row) => {
                    const rowBanner = row.response ? evaluationBanner(row.response.report) : null;
                    return (
                      <tr key={row.variant.id} className="border-b border-neutral-800/60 align-top">
                        <th scope="row" className="py-1 pr-2 font-medium text-neutral-200">
                          {row.variant.label}
                        </th>
                        <td className="py-1 pr-2 text-neutral-300">
                          {variantSummary(row.variant)}
                        </td>
                        <td className="py-1 pr-2 text-neutral-300">
                          {rowBanner && row.response
                            ? `${rowBanner.evaluation === 'partial' ? 'Partial' : 'Complete'} · ${row.response.report.summary.total} finding(s) · ${row.response.report.notEvaluated.length} not evaluated`
                            : (row.error ?? 'Unavailable')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
