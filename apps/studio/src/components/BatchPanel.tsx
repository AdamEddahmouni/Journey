import type { RunSummary } from '@shared/types';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

type BatchFormat = 'mp4' | 'webm' | 'gif';
type BatchAspect = 'source' | 'landscape' | 'portrait' | 'square';

const ASPECTS: Array<{
  id: BatchAspect;
  label: string;
  dims: { width: number; height: number } | null;
  gifDims: { width: number; height: number } | null;
}> = [
  { id: 'source', label: 'Source stage', dims: null, gifDims: null },
  {
    id: 'landscape',
    label: '16:9 landscape',
    dims: { width: 1920, height: 1080 },
    gifDims: { width: 1280, height: 720 },
  },
  { id: 'portrait', label: '9:16 portrait', dims: { width: 1080, height: 1920 }, gifDims: null },
  {
    id: 'square',
    label: '1:1 square',
    dims: { width: 1080, height: 1080 },
    gifDims: { width: 720, height: 720 },
  },
];

interface BatchOutput {
  name: string;
  format: BatchFormat;
  quality: string;
  stage: { width: number; height: number } | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  resumed: boolean;
  elapsedMs: number;
  bytes?: number;
  outputPath?: string;
  error?: string;
  failureKind?: string;
}

interface BatchJob {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  elapsedMs: number;
  error?: string;
  outputs: BatchOutput[];
}

interface BatchView {
  id: string;
  createdAt: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  fraction: number;
  concurrency: number;
  memoryBudgetMiB?: number;
  error?: string;
  manifest?: {
    status: string;
    totalOutputs: number;
    completedOutputs: number;
    failedOutputs: number;
    cancelledOutputs: number;
    effectiveConcurrency: number;
    scheduling?: {
      effectiveConcurrency: number;
      requestedConcurrency: number;
      memoryLimited: boolean;
      autoWorkersReduced: boolean;
      reason: string;
    };
    jobs: BatchJob[];
  };
  spec: { jobs: Array<{ id: string; runDir: string }> };
}

const cardClass =
  'grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5';
const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const primaryButton =
  'rounded-md bg-[#65d6e8] px-3 py-1.5 text-sm font-semibold text-neutral-950 hover:bg-[#8be3f0] disabled:cursor-not-allowed disabled:opacity-40';
const selectClass =
  'w-full min-w-0 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs text-neutral-200';

function formatFromName(name: string): BatchFormat | null {
  if (name.endsWith('.webm')) return 'webm';
  if (name.endsWith('.mp4')) return 'mp4';
  if (name.endsWith('.gif')) return 'gif';
  return null;
}

/** Batch exports over existing recordings using the core resource-aware scheduler. */
export function BatchPanel({ runs }: { runs: RunSummary[] }) {
  const [batches, setBatches] = useState<BatchView[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [formats, setFormats] = useState<Set<BatchFormat>>(new Set(['mp4']));
  const [aspect, setAspect] = useState<BatchAspect>('source');
  const [quality, setQuality] = useState<'draft' | 'balanced' | 'high'>('balanced');
  const [encoder, setEncoder] = useState<'software' | 'qsv' | 'nvenc' | 'auto'>('auto');
  const [workers, setWorkers] = useState<'auto' | '1' | '2' | '4'>('auto');
  const [concurrency, setConcurrency] = useState(1);
  const [memoryBudget, setMemoryBudget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{ url: string; format: BatchFormat } | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await api<{ batches: BatchView[] }>('/api/batches');
      setBatches(payload.batches);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load batches.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!batches.some((batch) => batch.status === 'running')) return;
    const timer = window.setInterval(() => void load(), 1_000);
    return () => window.clearInterval(timer);
  }, [batches, load]);

  const toggleRun = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleFormat = (format: BatchFormat) => {
    setFormats((current) => {
      const next = new Set(current);
      if (next.has(format)) next.delete(format);
      else next.add(format);
      return next;
    });
  };

  const aspectConfig = ASPECTS.find((entry) => entry.id === aspect) ?? ASPECTS[0]!;
  const gifPortraitConflict = aspect === 'portrait' && formats.has('gif');
  const canCreate =
    !busy &&
    selected.size > 0 &&
    formats.size > 0 &&
    !gifPortraitConflict &&
    (memoryBudget.trim() === '' ||
      (/^\d+$/.test(memoryBudget.trim()) && Number(memoryBudget) >= 1));

  const createBatch = async () => {
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    const outputs = [...formats].map((format) => {
      const dims = format === 'gif' ? aspectConfig.gifDims : aspectConfig.dims;
      return {
        name: `${format}-${aspect}-${quality}`,
        format,
        quality,
        ...(dims ? dims : {}),
        ...(format === 'mp4'
          ? { encoder, workers: workers === 'auto' ? 'auto' : Number(workers) }
          : {}),
      };
    });
    try {
      const created = await api<BatchView>('/api/batches', {
        method: 'POST',
        body: JSON.stringify({
          jobs: [...selected].map((runId) => ({ runId, outputs })),
          concurrency,
          ...(memoryBudget.trim() === '' ? {} : { memoryBudgetMiB: Number(memoryBudget) }),
        }),
      });
      setBatches((current) => [created, ...current.filter((batch) => batch.id !== created.id)]);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not start the batch.');
    } finally {
      setBusy(false);
    }
  };

  const act = async (id: string, action: 'cancel' | 'resume') => {
    setError(null);
    try {
      const updated = await api<BatchView>(`/api/batches/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
      });
      setBatches((current) => current.map((batch) => (batch.id === id ? updated : batch)));
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : `Could not ${action} batch.`);
    }
  };

  return (
    <section aria-labelledby="batch-heading" className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="batch-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Batch exports
        </h2>
        <button
          type="button"
          className="inline-flex min-h-6 items-center text-xs text-neutral-400 hover:text-neutral-200"
          onClick={() => void load()}
        >
          Refresh
        </button>
      </div>
      <p className="text-sm text-neutral-400">
        Export existing recordings together. The scheduler bounds active exports by memory and CPU.
      </p>

      {runs.length === 0 ? (
        <p className="text-sm text-neutral-400">Record a run first; it becomes a batch source.</p>
      ) : (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-neutral-400">
            Recordings
          </legend>
          <ul className="grid max-h-44 gap-1 overflow-y-auto">
            {runs.map((run) => (
              <li key={run.id}>
                <label className="flex min-w-0 items-center gap-2 rounded border border-neutral-800 px-2 py-1 text-xs hover:border-neutral-700">
                  <input
                    type="checkbox"
                    checked={selected.has(run.id)}
                    onChange={() => toggleRun(run.id)}
                    aria-label={`Include run ${run.id}`}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-neutral-300">
                    {run.id}
                  </span>
                  <span className="text-neutral-400">
                    {run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : run.status}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <fieldset className="grid min-w-0 gap-2">
          <legend className="text-xs font-medium uppercase tracking-wide text-neutral-400">
            Formats
          </legend>
          <div className="flex flex-wrap gap-3">
            {(['mp4', 'webm', 'gif'] as const).map((format) => (
              <label key={format} className="flex items-center gap-1.5 text-xs text-neutral-300">
                <input
                  type="checkbox"
                  checked={formats.has(format)}
                  onChange={() => toggleFormat(format)}
                  aria-label={`Output format ${format.toUpperCase()}`}
                />
                {format.toUpperCase()}
              </label>
            ))}
          </div>
          {gifPortraitConflict && (
            <p role="alert" className="text-xs text-amber-300">
              GIF export supports landscape or square up to 1280×720, not portrait.
            </p>
          )}
        </fieldset>

        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Aspect ratio
          <select
            className={selectClass}
            value={aspect}
            aria-label="Aspect ratio"
            onChange={(event) => setAspect(event.target.value as BatchAspect)}
          >
            {ASPECTS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>

        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Quality
          <select
            className={selectClass}
            value={quality}
            aria-label="Batch quality"
            onChange={(event) => setQuality(event.target.value as 'draft' | 'balanced' | 'high')}
          >
            <option value="draft">Draft</option>
            <option value="balanced">Balanced</option>
            <option value="high">High</option>
          </select>
        </label>

        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          MP4 encoder
          <select
            className={selectClass}
            value={encoder}
            aria-label="Batch encoder"
            onChange={(event) =>
              setEncoder(event.target.value as 'software' | 'qsv' | 'nvenc' | 'auto')
            }
          >
            <option value="auto">Auto</option>
            <option value="software">Software (libx264)</option>
            <option value="qsv">Intel Quick Sync (QSV)</option>
            <option value="nvenc">NVIDIA NVENC</option>
          </select>
        </label>

        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Composition workers
          <select
            className={selectClass}
            value={workers}
            aria-label="Batch composition workers"
            onChange={(event) => setWorkers(event.target.value as 'auto' | '1' | '2' | '4')}
          >
            <option value="auto">Auto</option>
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="4">4</option>
          </select>
        </label>

        <div className="grid min-w-0 grid-cols-2 gap-2">
          <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
            Concurrency
            <select
              className={selectClass}
              value={concurrency}
              aria-label="Batch concurrency"
              onChange={(event) => setConcurrency(Number(event.target.value))}
            >
              {[1, 2, 3, 4].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
            Memory budget (MiB)
            <input
              type="text"
              inputMode="numeric"
              className={selectClass}
              value={memoryBudget}
              placeholder="Auto"
              aria-label="Batch memory budget in MiB"
              onChange={(event) => setMemoryBudget(event.target.value)}
            />
          </label>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryButton}
          disabled={!canCreate}
          onClick={() => void createBatch()}
        >
          {busy ? 'Starting…' : `Start batch (${selected.size})`}
        </button>
        <span className="text-xs text-neutral-400">
          Outputs stay under the Studio batch folder; original recordings are never changed.
        </span>
      </div>

      {batches.length > 0 && (
        <ul className="grid min-w-0 grid-cols-1 gap-3">
          {batches.map((batch) => {
            const manifest = batch.manifest;
            const percent = Math.round(batch.fraction * 100);
            const jobIds = manifest
              ? manifest.jobs.map((job) => job.id)
              : batch.spec.jobs.map((job) => job.runDir);
            return (
              <li
                key={batch.id}
                className="grid min-w-0 grid-cols-1 gap-2 rounded-md border border-neutral-800 bg-neutral-950/40 p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 basis-40 truncate font-mono text-xs text-neutral-300">
                    {batch.id}
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-medium ${
                        batch.status === 'failed'
                          ? 'text-red-400'
                          : batch.status === 'completed'
                            ? 'text-emerald-300'
                            : batch.status === 'running'
                              ? 'text-[#65d6e8]'
                              : 'text-amber-300'
                      }`}
                    >
                      {batch.status}
                    </span>
                    {batch.status === 'running' && (
                      <button
                        type="button"
                        className={secondaryButton}
                        aria-label={`Cancel batch ${batch.id}`}
                        onClick={() => void act(batch.id, 'cancel')}
                      >
                        Cancel
                      </button>
                    )}
                    {(batch.status === 'cancelled' ||
                      batch.status === 'failed' ||
                      batch.status === 'interrupted') && (
                      <button
                        type="button"
                        className={secondaryButton}
                        aria-label={`Resume batch ${batch.id}`}
                        onClick={() => void act(batch.id, 'resume')}
                      >
                        Resume
                      </button>
                    )}
                  </div>
                </div>
                <div
                  role="progressbar"
                  aria-label={`Batch ${batch.id} progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  className="h-1.5 overflow-hidden rounded-full bg-neutral-800"
                >
                  <div
                    className="h-full rounded-full bg-[#65d6e8]"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <p className="text-xs text-neutral-400">
                  {percent}% · requested concurrency {batch.concurrency}
                  {manifest?.scheduling
                    ? ` · effective ${manifest.scheduling.effectiveConcurrency} (${manifest.scheduling.reason})`
                    : ''}
                  {batch.memoryBudgetMiB ? ` · budget ${batch.memoryBudgetMiB} MiB` : ''}
                </p>
                {batch.error && (
                  <p role="alert" className="break-words text-xs text-red-400">
                    {batch.error}
                  </p>
                )}
                <ul className="grid min-w-0 grid-cols-1 gap-1">
                  {jobIds.map((jobId) => {
                    const job = manifest?.jobs.find((entry) => entry.id === jobId);
                    return (
                      <li
                        key={jobId}
                        className="grid min-w-0 grid-cols-1 gap-1 rounded border border-neutral-800 px-2 py-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate font-mono text-neutral-300">
                            {jobId}
                          </span>
                          <span className="text-neutral-400">{job?.status ?? 'pending'}</span>
                        </div>
                        {job?.error && (
                          <p className="break-words text-xs text-red-400">{job.error}</p>
                        )}
                        {job && job.outputs.length > 0 && (
                          <ul className="grid min-w-0 grid-cols-1 gap-0.5 text-xs">
                            {job.outputs.map((output) => {
                              const url = `/api/batches/${encodeURIComponent(batch.id)}/outputs/${encodeURIComponent(job.id)}/${encodeURIComponent(output.name)}`;
                              const format =
                                (output.outputPath ? formatFromName(output.outputPath) : null) ??
                                (output.format as BatchFormat);
                              return (
                                <li
                                  key={output.name}
                                  className="flex min-w-0 flex-wrap items-center gap-2 text-neutral-400"
                                >
                                  <span className="min-w-0 flex-1 truncate font-mono">
                                    {output.name}.{output.format}
                                  </span>
                                  <span
                                    className={
                                      output.status === 'failed' || output.status === 'cancelled'
                                        ? 'text-red-400'
                                        : output.status === 'completed'
                                          ? 'text-emerald-300'
                                          : ''
                                    }
                                  >
                                    {output.status}
                                    {output.resumed ? ' (reused)' : ''}
                                    {output.elapsedMs > 0 ? ` · ${output.elapsedMs} ms` : ''}
                                    {output.stage
                                      ? ` · ${output.stage.width}×${output.stage.height}`
                                      : ''}
                                  </span>
                                  {output.status === 'completed' && (
                                    <>
                                      <button
                                        type="button"
                                        className="inline-flex min-h-6 min-w-6 items-center justify-center rounded border border-neutral-700 px-1.5 text-[11px] hover:border-neutral-500"
                                        aria-label={`Play batch output ${batch.id} ${job.id} ${output.name}`}
                                        onClick={() => setPlaying({ url, format })}
                                      >
                                        Play
                                      </button>
                                      <a
                                        className="inline-flex min-h-6 min-w-6 items-center justify-center rounded border border-neutral-700 px-1.5 text-[11px] hover:border-neutral-500"
                                        href={url}
                                        download={`${job.id}-${output.name}.${output.format}`}
                                      >
                                        Download
                                      </a>
                                    </>
                                  )}
                                  {(output.error || output.failureKind) && (
                                    <span className="min-w-0 basis-full break-words text-red-400">
                                      {output.failureKind ? `${output.failureKind}: ` : ''}
                                      {output.error ?? ''}
                                    </span>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {playing && playing.url.includes(encodeURIComponent(batch.id)) && (
                  <div className="grid gap-1">
                    <video
                      key={playing.url}
                      src={playing.url}
                      controls
                      autoPlay
                      className="max-h-64 w-full rounded border border-neutral-800 bg-black"
                    />
                    <button
                      type="button"
                      className="justify-self-start text-xs text-neutral-400 hover:text-neutral-200"
                      onClick={() => setPlaying(null)}
                    >
                      Close preview
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
