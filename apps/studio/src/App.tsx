import { safeParseProject, type JourneyProject } from '@journey/protocol';
import type {
  CreateRunResponse,
  ExportResponse,
  HealthResponse,
  JobEvent,
  JobSummary,
  PlanResponse,
  RunSummary,
  StoredProjectSummary,
} from '@shared/types';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ProjectsPanel } from '@/components/ProjectsPanel';
import { Logo } from '@/components/Logo';
import { StepList } from '@/components/StepList';
import { useJobStream } from '@/hooks/useJobStream';
import { api, postJson } from '@/lib/api';
import { errorMessage } from '@/lib/utils';

const primaryButton =
  'rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-white disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'w-full rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none';
const cardClass = 'grid gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5';

/** Common presentation stages. The application viewport is always 1920x1080. */
const PRESETS = [
  { label: 'Landscape 1080p (16:9)', width: 1920, height: 1080 },
  { label: 'Landscape 720p (16:9)', width: 1280, height: 720 },
  { label: 'Square 1080 (1:1)', width: 1080, height: 1080 },
  { label: 'Portrait 1080p (9:16)', width: 1080, height: 1920 },
  { label: 'Portrait 4:5', width: 1080, height: 1350 },
] as const;

function presetFor(width: number, height: number): string {
  return PRESETS.find((preset) => preset.width === width && preset.height === height)?.label ?? '';
}

export default function App() {
  const [url, setUrl] = useState('http://localhost:3000');
  const [goal, setGoal] = useState('');
  const [mode, setMode] = useState<'automatic' | 'ai'>('automatic');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [pace, setPace] = useState<'fast' | 'normal' | 'slow'>('normal');
  const [exportFormat, setExportFormat] = useState<'mp4' | 'webm' | 'gif'>('mp4');

  const [project, setProject] = useState<JourneyProject | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);

  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<JobSummary | null>(null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoFormat, setVideoFormat] = useState<'mp4' | 'webm' | 'gif'>('mp4');

  const [busy, setBusy] = useState<'plan' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [projectRefresh, setProjectRefresh] = useState(0);
  const [aiInfo, setAiInfo] = useState<HealthResponse['ai'] | null>(null);
  const [undoStack, setUndoStack] = useState<JourneyProject[]>([]);
  const [redoStack, setRedoStack] = useState<JourneyProject[]>([]);
  const importInput = useRef<HTMLInputElement | null>(null);

  const refreshRuns = useCallback(async () => {
    try {
      const payload = await api<{ runs: RunSummary[] }>('/api/runs');
      setRuns(payload.runs);
    } catch {
      // The runs panel is informational; errors surface through the banner elsewhere.
    }
  }, []);

  useEffect(() => {
    void refreshRuns();
  }, [refreshRuns]);

  // What the AI planner would send, and where - shown before anything leaves
  // the machine. The endpoint is an origin; the key never reaches the UI.
  useEffect(() => {
    void (async () => {
      try {
        const health = await api<HealthResponse>('/api/health');
        setAiInfo(health.ai ?? null);
      } catch {
        // Generic disclosure wording is used if health is unavailable.
      }
    })();
  }, []);

  const handleJobEvent = useCallback(
    (event: JobEvent) => {
      // Keep a bounded log; the panel only shows the tail.
      setEvents((previous) => [...previous, event].slice(-50));
      setJob((previous) => {
        if (!previous) return previous;
        if (event.type === 'progress') {
          return {
            ...previous,
            progress: event.progress ?? previous.progress,
            message: event.message ?? previous.message,
          };
        }
        if (event.type === 'log') {
          return { ...previous, message: event.message ?? previous.message };
        }
        return {
          ...previous,
          status: event.status ?? previous.status,
          progress: event.status === 'completed' ? 1 : previous.progress,
          message: event.message ?? previous.message,
          result: event.result ?? previous.result,
          error: event.error ?? null,
          finishedAt: new Date().toISOString(),
        };
      });
      if (event.type !== 'done') return;
      if (event.result?.runId) {
        setVideoUrl(`/api/runs/${encodeURIComponent(event.result.runId)}/video?t=${Date.now()}`);
        setVideoFormat(formatFromPath(event.result.videoPath) ?? 'mp4');
      }
      void refreshRuns();
    },
    [refreshRuns],
  );

  useJobStream(jobId, handleJobEvent);

  const startJob = (kind: JobSummary['kind'], jobIdFromServer: string) => {
    setEvents([]);
    setVideoUrl(null);
    setJob({
      id: jobIdFromServer,
      kind,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      progress: 0,
      message: 'Starting',
      result: null,
      error: null,
    });
    setJobId(jobIdFromServer);
  };

  const planProject = async () => {
    setBusy('plan');
    setError(null);
    setNotes([]);
    try {
      const response = await postJson<PlanResponse>('/api/plan', {
        url,
        goal: goal.trim() || undefined,
        mode,
      });
      setProject(response.project);
      setSavedId(null);
      setNotes(response.notes);
      setUndoStack([]);
      setRedoStack([]);
      setEvents([]);
      setJob(null);
      setJobId(null);
      setVideoUrl(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const startRun = async (kind: 'preview' | 'record') => {
    if (!project) return;
    setError(null);
    try {
      const response = await postJson<CreateRunResponse>('/api/runs', {
        project,
        kind,
        theme,
        pace,
      });
      startJob(kind, response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const startExport = async (runId: string) => {
    setError(null);
    try {
      const response = await postJson<ExportResponse>(
        `/api/runs/${encodeURIComponent(runId)}/export`,
        { theme, pace, format: exportFormat },
      );
      startJob('export', response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const cancelJob = async () => {
    if (!jobId) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const saveProject = async () => {
    if (!project) return;
    setBusy('save');
    setError(null);
    try {
      const saved = savedId
        ? await api<StoredProjectSummary>(`/api/projects/${encodeURIComponent(savedId)}`, {
            method: 'PUT',
            body: JSON.stringify({ project }),
          })
        : await postJson<StoredProjectSummary>('/api/projects', { project });
      setSavedId(saved.id);
      setProjectRefresh((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const openProject = async (projectId: string) => {
    setError(null);
    try {
      const payload = await api<{ project: JourneyProject }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
      setProject(payload.project);
      setSavedId(projectId);
      setNotes([]);
      setUndoStack([]);
      setRedoStack([]);
      setEvents([]);
      setJob(null);
      setJobId(null);
      setVideoUrl(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const updateProject = (patch: Partial<JourneyProject>) => {
    if (!project) return;
    setUndoStack((stack) => [...stack.slice(-99), project]);
    setRedoStack([]);
    setProject({ ...project, ...patch });
  };

  const updatePresentation = (patch: Partial<JourneyProject['presentation']>) => {
    if (!project) return;
    updateProject({ presentation: { ...project.presentation, ...patch } });
  };

  const undo = () => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous || !project) return;
    setUndoStack(undoStack.slice(0, -1));
    setRedoStack([...redoStack, project]);
    setProject(previous);
  };

  const redo = () => {
    const next = redoStack[redoStack.length - 1];
    if (!next || !project) return;
    setRedoStack(redoStack.slice(0, -1));
    setUndoStack([...undoStack, project]);
    setProject(next);
  };

  // Editor shortcuts stay out of text fields, where native undo is correct.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  const exportProject = () => {
    if (!project) return;
    const blob = new Blob([`${JSON.stringify(project, null, 2)}\n`], {
      type: 'application/json',
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${project.name.replace(/[^\w.-]+/g, '-') || 'journey'}.journey.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const importProject = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow importing the same file again after a correction.
    event.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const parsed = safeParseProject(JSON.parse(await file.text()));
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.') || 'project'}: ${issue.message}`)
            .join('; '),
        );
      }
      setProject(parsed.data);
      setSavedId(null);
      setNotes([]);
      setUndoStack([]);
      setRedoStack([]);
      setJob(null);
      setJobId(null);
      setVideoUrl(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const logLines = events
    .filter((event) => event.message)
    .slice(-8)
    .map((event) => event.message as string);

  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto grid max-w-6xl gap-6 px-6 py-10">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Logo />
            <h1 className="mt-3 text-3xl font-semibold tracking-tight">
              From working app to product demonstration.
            </h1>
          </div>
          <span className="rounded-full border border-neutral-800 px-3 py-1 text-xs text-neutral-400">
            local-first · no account required
          </span>
        </header>

        {error && (
          <div className="rounded-md border border-red-900/60 bg-red-950/30 px-4 py-3 text-sm text-red-300">
            {error}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
          <section className={cardClass}>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
              Source application
            </h2>
            <label className="grid gap-2 text-sm font-medium">
              URL
              <input
                type="url"
                className={fieldClass}
                placeholder="http://localhost:3000"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <label className="grid gap-2 text-sm font-medium">
              Demonstration objective{' '}
              <span className="font-normal text-neutral-500">(optional)</span>
              <textarea
                rows={2}
                className={fieldClass}
                placeholder="Show the main features of the application."
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-3">
              <label className="grid gap-1 text-xs text-neutral-400">
                Planner
                <select
                  className={fieldClass}
                  value={mode}
                  onChange={(event) => setMode(event.target.value as 'automatic' | 'ai')}
                >
                  <option value="automatic">Automatic (no AI)</option>
                  <option value="ai">AI-assisted</option>
                </select>
              </label>
              <label className="grid gap-1 text-xs text-neutral-400">
                Theme
                <select
                  className={fieldClass}
                  value={theme}
                  onChange={(event) => setTheme(event.target.value as 'dark' | 'light')}
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </label>
              <label className="grid gap-1 text-xs text-neutral-400">
                Pace
                <select
                  className={fieldClass}
                  value={pace}
                  onChange={(event) => setPace(event.target.value as 'fast' | 'normal' | 'slow')}
                >
                  <option value="fast">Fast</option>
                  <option value="normal">Normal</option>
                  <option value="slow">Slow</option>
                </select>
              </label>
            </div>
            {mode === 'ai' && (
              <p className="text-xs leading-relaxed text-neutral-500">
                AI-assisted planning sends the discovered application map (page URLs, titles,
                headings, landmarks and control labels, roles and states - never typed values,
                cookies or screenshots) to{' '}
                {aiInfo?.endpoint ? (
                  <>
                    <code className="text-neutral-300">{aiInfo.endpoint}</code> (
                    {aiInfo.local ? 'local model endpoint' : 'remote AI provider'})
                  </>
                ) : (
                  'the provider configured in JOURNEY_AI_BASE_URL'
                )}
                {aiInfo && !aiInfo.configured
                  ? ' - none configured, so deterministic planning will be used'
                  : ''}
                .
              </p>
            )}
            <div>
              <button
                type="button"
                className={primaryButton}
                disabled={busy === 'plan' || !url.trim()}
                onClick={() => void planProject()}
              >
                {busy === 'plan' ? 'Inspecting application…' : 'Discover & plan'}
              </button>
            </div>
            {notes.length > 0 && (
              <ul className="grid gap-1 text-xs text-amber-300/80">
                {notes.map((note, index) => (
                  <li key={index}>Note: {note}</li>
                ))}
              </ul>
            )}
          </section>

          <section className={cardClass}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
                Demonstration sequence
              </h2>
              {project && (
                <span className="text-xs text-neutral-500">{project.steps.length} steps</span>
              )}
            </div>
            {project ? (
              <>
                <input
                  aria-label="Project name"
                  className={fieldClass}
                  value={project.name}
                  onChange={(event) => updateProject({ name: event.target.value })}
                />
                <div className="grid gap-2 rounded-md border border-neutral-800 bg-neutral-900/40 p-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="grid gap-1 text-xs text-neutral-400">
                      Preset
                      <select
                        aria-label="Presentation preset"
                        className={fieldClass}
                        value={presetFor(project.presentation.width, project.presentation.height)}
                        onChange={(event) => {
                          const preset = PRESETS.find(
                            (candidate) => candidate.label === event.target.value,
                          );
                          if (preset) {
                            updatePresentation({ width: preset.width, height: preset.height });
                          }
                        }}
                      >
                        <option value="">Custom</option>
                        {PRESETS.map((preset) => (
                          <option key={preset.label} value={preset.label}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs text-neutral-400">
                      Width
                      <input
                        aria-label="Presentation width"
                        type="number"
                        min={320}
                        max={7680}
                        className={`${fieldClass} w-24`}
                        value={project.presentation.width}
                        onChange={(event) => {
                          const value = event.target.valueAsNumber;
                          if (Number.isInteger(value) && value >= 320 && value <= 7680) {
                            updatePresentation({ width: value });
                          }
                        }}
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-neutral-400">
                      Height
                      <input
                        aria-label="Presentation height"
                        type="number"
                        min={240}
                        max={4320}
                        className={`${fieldClass} w-24`}
                        value={project.presentation.height}
                        onChange={(event) => {
                          const value = event.target.valueAsNumber;
                          if (Number.isInteger(value) && value >= 240 && value <= 4320) {
                            updatePresentation({ height: value });
                          }
                        }}
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-neutral-400">
                      FPS
                      <input
                        aria-label="Presentation frame rate"
                        type="number"
                        min={1}
                        max={120}
                        className={`${fieldClass} w-20`}
                        value={project.presentation.fps}
                        onChange={(event) => {
                          const value = event.target.valueAsNumber;
                          if (Number.isInteger(value) && value >= 1 && value <= 120) {
                            updatePresentation({ fps: value });
                          }
                        }}
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-neutral-400">
                      Motion
                      <select
                        aria-label="Motion mode"
                        className={fieldClass}
                        value={project.presentation.motion}
                        onChange={(event) =>
                          updatePresentation({
                            motion: event.target.value as 'smooth' | 'none',
                          })
                        }
                      >
                        <option value="smooth">Smooth</option>
                        <option value="none">Reduced</option>
                      </select>
                    </label>
                  </div>
                  <p className="text-xs text-neutral-500">
                    Output stage only: the application keeps its own viewport, so a different aspect
                    ratio letterboxes rather than reflows the app.
                  </p>
                </div>
                <StepList steps={project.steps} onChange={(steps) => updateProject({ steps })} />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={undoStack.length === 0}
                    onClick={undo}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={redoStack.length === 0}
                    onClick={redo}
                  >
                    Redo
                  </button>
                  <button type="button" className={secondaryButton} onClick={exportProject}>
                    Export JSON
                  </button>
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => importInput.current?.click()}
                  >
                    Import JSON
                  </button>
                  <input
                    ref={importInput}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(event) => void importProject(event)}
                  />
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy === 'save'}
                    onClick={() => void saveProject()}
                  >
                    {savedId ? 'Update saved project' : 'Save project'}
                  </button>
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => void startRun('preview')}
                  >
                    Preview run
                  </button>
                  <button
                    type="button"
                    className={primaryButton}
                    onClick={() => void startRun('record')}
                  >
                    Record {project.presentation.width}×{project.presentation.height}
                  </button>
                </div>
              </>
            ) : (
              <div className="grid gap-2">
                <p className="text-sm text-neutral-500">
                  Plan a demonstration from a URL, open a saved project below, or import a project
                  file.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => importInput.current?.click()}
                  >
                    Import JSON
                  </button>
                  <input
                    ref={importInput}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(event) => void importProject(event)}
                  />
                </div>
              </div>
            )}
          </section>
        </div>

        {job && (
          <section className={cardClass}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
                {job.kind} run · {job.status}
              </h2>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-neutral-500">
                  {Math.round(job.progress * 100)}%
                </span>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={job.status !== 'running'}
                  onClick={() => void cancelJob()}
                >
                  Cancel
                </button>
              </div>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-neutral-800">
              <div
                className="h-full rounded-full bg-[#65d6e8] transition-[width] duration-300"
                style={{ width: `${Math.round(job.progress * 100)}%` }}
              />
            </div>
            <div className="grid gap-1 font-mono text-xs text-neutral-400">
              {logLines.length === 0 && <p className="text-neutral-600">Waiting for output…</p>}
              {logLines.map((line, index) => (
                <p key={index} className="truncate">
                  {line}
                </p>
              ))}
              {job.error && <p className="text-red-400">{job.error}</p>}
            </div>
          </section>
        )}

        {videoUrl && (
          <section className={cardClass}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
                Demonstration video
              </h2>
              {job?.result?.runId && (
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => void startExport(job.result!.runId!)}
                >
                  Re-export with current theme
                </button>
              )}
            </div>
            {videoFormat === 'gif' ? (
              // A GIF is an image, not a video stream: the video element would
              // not animate it.
              <img
                className="w-full rounded-lg border border-neutral-800"
                src={videoUrl}
                alt="Demonstration GIF"
              />
            ) : (
              <video
                className="w-full rounded-lg border border-neutral-800"
                controls
                src={videoUrl}
              />
            )}
            {job?.result?.durationMs != null && (
              <p className="text-xs text-neutral-500">
                {(job.result.durationMs / 1000).toFixed(1)}s
                {job.result.output
                  ? ` · ${job.result.output.width}×${job.result.output.height} · ${job.result.output.fps} fps`
                  : ''}{' '}
                · {videoFormat === 'mp4' ? 'H.264 MP4' : videoFormat.toUpperCase()}
              </p>
            )}
          </section>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          <section className={cardClass}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
                Recent runs
              </h2>
              <div className="flex items-center gap-2">
                <label className="text-xs text-neutral-500" htmlFor="export-format">
                  Export
                </label>
                <select
                  id="export-format"
                  value={exportFormat}
                  onChange={(event) =>
                    setExportFormat(event.target.value as 'mp4' | 'webm' | 'gif')
                  }
                  className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-300"
                >
                  <option value="mp4">MP4</option>
                  <option value="webm">WebM</option>
                  <option value="gif">GIF</option>
                </select>
                <button
                  type="button"
                  className="text-xs text-neutral-500 hover:text-neutral-300"
                  onClick={() => void refreshRuns()}
                >
                  Refresh
                </button>
              </div>
            </div>
            {runs.length === 0 ? (
              <p className="text-sm text-neutral-500">No runs recorded yet.</p>
            ) : (
              <ul className="grid gap-2">
                {runs.slice(0, 8).map((run) => (
                  <li
                    key={run.id}
                    className="flex items-center gap-3 rounded-md border border-neutral-800 px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">
                      {run.id}
                    </span>
                    <span className="shrink-0 text-xs text-neutral-500">
                      {run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : run.status}
                    </span>
                    <button
                      type="button"
                      className="rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40"
                      disabled={!run.video}
                      onClick={() => {
                        setVideoUrl(
                          `/api/runs/${encodeURIComponent(run.id)}/video?t=${Date.now()}`,
                        );
                        setVideoFormat(formatFromPath(run.video) ?? 'mp4');
                      }}
                    >
                      Play
                    </button>
                    <button
                      type="button"
                      className="rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500"
                      onClick={() => void startExport(run.id)}
                    >
                      Export
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-400">
              Saved projects
            </h2>
            <ProjectsPanel refreshKey={projectRefresh} onOpen={(id) => void openProject(id)} />
          </section>
        </div>
      </div>
    </main>
  );
}

/** Container of an exported file, for choosing the right player element. */
function formatFromPath(path: string | null | undefined): 'mp4' | 'webm' | 'gif' | null {
  const lower = path?.toLowerCase() ?? '';
  if (lower.endsWith('.webm')) return 'webm';
  if (lower.endsWith('.gif')) return 'gif';
  if (lower.endsWith('.mp4')) return 'mp4';
  return null;
}
