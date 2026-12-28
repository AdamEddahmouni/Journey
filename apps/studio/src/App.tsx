import {
  safeParseAnyProject,
  stepTimeline,
  type AnyJourneyProject,
  type DesktopProject,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type {
  CreateRunResponse,
  ExportQuality,
  ExportResponse,
  HealthResponse,
  JobEvent,
  JobSummary,
  OpenSessionResponse,
  PlanJobResponse,
  RunDetailResponse,
  RunSummary,
  StoredProjectSummary,
} from '@shared/types';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { JobPanel } from '@/components/JobPanel';
import { ApplicationMap } from '@/components/ApplicationMap';
import { BatchPanel } from '@/components/BatchPanel';
import { DesktopProjectEditor } from '@/components/DesktopProjectEditor';
import { SessionsPanel } from '@/components/SessionsPanel';
import { ProjectsPanel } from '@/components/ProjectsPanel';
import { Logo } from '@/components/Logo';
import { PresentationControls } from '@/components/PresentationControls';
import { PresentationElements } from '@/components/PresentationElements';
import { RunIntelligencePanel } from '@/components/RunIntelligencePanel';
import { RunsPanel } from '@/components/RunsPanel';
import { SourcePanel, type SourceOptions } from '@/components/SourcePanel';
import { StepList } from '@/components/StepList';
import { Timeline } from '@/components/Timeline';
import { VideoPanel } from '@/components/VideoPanel';
import { useJobStream } from '@/hooks/useJobStream';
import { PanelApiError } from '@/components/PanelApiError';
import { isUnreachableStudioApiError } from '@/lib/api-errors';
import { api, postJson, subscribeStudioApiConnectivity } from '@/lib/api';
import { buildDiagnostics } from '@/lib/diagnostics';
import { stepsChangeKey } from '@/lib/steps';
import { errorMessage } from '@/lib/utils';

const primaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-white disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'min-h-9 w-full rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const cardClass =
  'grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5';

export default function App() {
  const [source, setSource] = useState<SourceOptions>({
    url: 'http://localhost:3000',
    goal: '',
    mode: 'automatic',
    theme: 'dark',
    pace: 'normal',
    maxPages: '10',
    maxDepth: '2',
    timeoutSeconds: '60',
  });
  const [exportFormat, setExportFormat] = useState<'mp4' | 'webm' | 'gif'>('mp4');
  /** Mirrors the CLI's --allow-consequential-actions, off by default. */
  const [allowConsequential, setAllowConsequential] = useState(false);

  const [project, setProject] = useState<JourneyProject | null>(null);
  /** Version 2 desktop project (ADR 0009); mutually exclusive with `project`. */
  const [desktopProject, setDesktopProject] = useState<DesktopProject | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  /** Projected run whose stored project a desktop save also updates. */
  const [sourceRunId, setSourceRunId] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  /** Edits since the last plan/open/import/save: replaced only on confirmation. */
  const [dirty, setDirty] = useState(false);
  /** Changes when a different project replaces the open one. */
  const projectEpoch = useRef(0);
  /** Changes on every content edit, including edits made during a save. */
  const editVersion = useRef(0);
  /** Identifies the latest save request so an older one cannot clear busy state. */
  const saveToken = useRef(0);
  /** A run whose video is being shown, independent of the last job. */
  const [viewedRunId, setViewedRunId] = useState<string | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<JobSummary | null>(null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoFormat, setVideoFormat] = useState<'mp4' | 'webm' | 'gif'>('mp4');
  /** Temporary draft preview artifact; never the canonical run video. */
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFormat, setPreviewFormat] = useState<'mp4' | 'webm' | 'gif'>('mp4');
  /** Run detail for diagnostics: engine, probe, frames and output facts. */
  const [runDetail, setRunDetail] = useState<RunDetailResponse | null>(null);

  const [busy, setBusy] = useState<'plan' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [projectRefresh, setProjectRefresh] = useState(0);
  const [aiInfo, setAiInfo] = useState<HealthResponse['ai'] | null>(null);
  /** Null until the first health probe finishes. */
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  const [apiReachabilityError, setApiReachabilityError] = useState<unknown>(null);
  const previousApiReachability = useRef<boolean | null>(null);
  const healthProbeSequence = useRef(0);
  const [undoStack, setUndoStack] = useState<JourneyProject[]>([]);
  const [redoStack, setRedoStack] = useState<JourneyProject[]>([]);
  /** The last continuous edit, so its changes share one undo entry. */
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  /** Targets excluded from the next plan, chosen in the application map. */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  // Exclusions belong to the application they were chosen in: a different
  // project target must not inherit them.
  const projectTarget = project?.target.url;
  useEffect(() => {
    setExcluded(new Set());
  }, [projectTarget]);
  const importInput = useRef<HTMLInputElement | null>(null);
  const sequenceHeading = useRef<HTMLHeadingElement | null>(null);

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

  const probeApiHealth = useCallback(async () => {
    const request = ++healthProbeSequence.current;
    try {
      const health = await api<HealthResponse>('/api/health');
      if (request !== healthProbeSequence.current) return;
      const recovered = previousApiReachability.current === false;
      previousApiReachability.current = true;
      setAiInfo(health.ai ?? null);
      setApiReachable(true);
      setApiReachabilityError(null);
      if (recovered) {
        // Keep effects outside React's state updater, which must stay pure.
        setProjectRefresh((key) => key + 1);
        void refreshRuns();
      }
    } catch (cause) {
      if (request !== healthProbeSequence.current) return;
      if (!isUnreachableStudioApiError(cause)) return;
      previousApiReachability.current = false;
      setAiInfo(null);
      setApiReachable(false);
      setApiReachabilityError(cause);
    }
  }, [refreshRuns]);

  useEffect(() => {
    const unsubscribe = subscribeStudioApiConnectivity((reachable, error) => {
      const recovered = previousApiReachability.current === false && reachable;
      previousApiReachability.current = reachable;
      if (reachable) {
        setApiReachable(true);
        setApiReachabilityError(null);
        if (recovered) {
          void probeApiHealth();
          setProjectRefresh((key) => key + 1);
          void refreshRuns();
        }
        return;
      }
      if (error !== undefined && isUnreachableStudioApiError(error)) {
        setAiInfo(null);
        setApiReachable(false);
        setApiReachabilityError(error);
      }
    });
    void probeApiHealth();
    return unsubscribe;
  }, [probeApiHealth, refreshRuns]);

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
      // A finished plan loads into the editor. A failed or cancelled plan keeps
      // its job panel (with the error) so the reason stays visible.
      const planResult = event.result?.plan;
      if (planResult) {
        projectEpoch.current += 1;
        editVersion.current = 0;
        setProject(planResult.project);
        setDesktopProject(null);
        setSavedId(null);
        setSourceRunId(null);
        setNotes(planResult.notes);
        setDirty(false);
        setUndoStack([]);
        setRedoStack([]);
        setVideoUrl(null);
        setPreviewUrl(null);
        setJob(null);
        setJobId(null);
        setEvents([]);
        // Move keyboard focus to the result so it is announced and editable.
        requestAnimationFrame(() => sequenceHeading.current?.focus());
        return;
      }
      if (event.result?.runId) {
        setViewedRunId(null);
        if (event.result.preview && event.result.previewUrl) {
          // Show the preview artifact in its own clearly labelled block. The
          // canonical exported-video reference and run manifest are untouched.
          setVideoUrl(null);
          setPreviewUrl(`${event.result.previewUrl}?t=${Date.now()}`);
          setPreviewFormat(formatFromPath(event.result.videoPath) ?? 'mp4');
        } else {
          setPreviewUrl(null);
          setVideoUrl(`/api/runs/${encodeURIComponent(event.result.runId)}/video?t=${Date.now()}`);
          setVideoFormat(formatFromPath(event.result.videoPath) ?? 'mp4');
        }
      }
      void refreshRuns();
    },
    [refreshRuns],
  );

  useJobStream(jobId, handleJobEvent);

  // Load the shown run's stored facts for diagnostics. A stale response for a
  // previous run is ignored, and a missing detail never blocks playback.
  const detailRunId = viewedRunId ?? job?.result?.runId ?? null;
  useEffect(() => {
    if (!detailRunId) {
      setRunDetail(null);
      return;
    }
    let cancelled = false;
    void api<RunDetailResponse>(`/api/runs/${encodeURIComponent(detailRunId)}`)
      .then((detail) => {
        if (!cancelled) setRunDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setRunDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [detailRunId, job?.status, runs]);

  const startJob = (kind: JobSummary['kind'], jobIdFromServer: string) => {
    setEvents([]);
    setVideoUrl(null);
    setPreviewUrl(null);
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
    if (!confirmReplace()) return;
    setBusy('plan');
    setError(null);
    setNotes([]);
    try {
      const budget = (value: string): number | undefined => {
        const parsed = Number(value);
        return value.trim() !== '' && Number.isFinite(parsed) ? parsed : undefined;
      };
      const maxPages = budget(source.maxPages);
      const maxDepth = budget(source.maxDepth);
      const timeoutSeconds = budget(source.timeoutSeconds);
      const response = await postJson<PlanJobResponse>('/api/plan', {
        url: source.url,
        goal: source.goal.trim() || undefined,
        mode: source.mode,
        // Only exclusions chosen for this very application apply.
        ...(project && source.url === project.target.url && excluded.size > 0
          ? { exclude: [...excluded] }
          : {}),
        ...(maxPages === undefined ? {} : { maxPages }),
        ...(maxDepth === undefined ? {} : { maxDepth }),
        ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      });
      startJob('plan', response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy((current) => (current === 'plan' ? null : current));
    }
  };

  const startRun = async (kind: 'preview' | 'record') => {
    if (!project) return;
    setError(null);
    try {
      const response = await postJson<CreateRunResponse>('/api/runs', {
        project,
        kind,
        theme: source.theme,
        pace: source.pace,
        allowConsequentialActions: allowConsequential,
      });
      startJob(kind, response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  /**
   * Re-render a stored run from its frames (no browser). `draft` is a fast
   * preview; `useCurrentStage` applies the open project's stage size so a
   * presentation-size edit can be previewed against the existing recording.
   */
  const startExport = async (
    runId: string,
    options: { quality?: ExportQuality; useCurrentStage?: boolean } = {},
  ) => {
    setError(null);
    try {
      const response = await postJson<ExportResponse>(
        `/api/runs/${encodeURIComponent(runId)}/export`,
        {
          theme: source.theme,
          pace: source.pace,
          format: exportFormat,
          quality: options.quality ?? 'balanced',
          ...(options.useCurrentStage && project
            ? { stage: { width: project.presentation.width, height: project.presentation.height } }
            : {}),
        },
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

  const loadProject = (next: AnyJourneyProject, id: string | null, runId: string | null = null) => {
    projectEpoch.current += 1;
    editVersion.current = 0;
    if (next.schemaVersion === 2) {
      setDesktopProject(next);
      setProject(null);
    } else {
      setProject(next);
      setDesktopProject(null);
    }
    setSavedId(id);
    setSourceRunId(runId);
    setDirty(false);
    setNotes([]);
    setUndoStack([]);
    setRedoStack([]);
    setEvents([]);
    setJob(null);
    setJobId(null);
    setVideoUrl(null);
    setPreviewUrl(null);
  };

  const activeProject: AnyJourneyProject | null = desktopProject ?? project;

  const saveProject = async () => {
    if (!activeProject || busy === 'save') return;
    const startingEpoch = projectEpoch.current;
    const startingEdit = editVersion.current;
    const token = saveToken.current + 1;
    saveToken.current = token;
    setBusy('save');
    setError(null);
    try {
      const runId = desktopProject && sourceRunId ? sourceRunId : undefined;
      const payload = { project: activeProject, ...(runId === undefined ? {} : { runId }) };
      const saved = savedId
        ? await api<StoredProjectSummary>(`/api/projects/${encodeURIComponent(savedId)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await postJson<StoredProjectSummary>('/api/projects', payload);
      // Ignore the response if another project replaced this one during the save.
      if (projectEpoch.current === startingEpoch) {
        setSavedId(saved.id);
        setSourceRunId(saved.runId ?? runId ?? null);
        // Edits made while the request was in flight are still unsaved.
        if (editVersion.current === startingEdit) setDirty(false);
      }
      setProjectRefresh((value) => value + 1);
      void refreshRuns();
    } catch (cause) {
      if (projectEpoch.current === startingEpoch) setError(errorMessage(cause));
    } finally {
      if (saveToken.current === token) {
        setBusy((current) => (current === 'save' ? null : current));
      }
    }
  };

  const updateDesktopProject = (patch: Partial<DesktopProject>) => {
    if (!desktopProject) return;
    editVersion.current += 1;
    setDesktopProject({ ...desktopProject, ...patch });
    setDirty(true);
  };

  const openSession = (result: OpenSessionResponse) => {
    if (!confirmReplace()) return;
    projectEpoch.current += 1;
    editVersion.current = 0;
    if (result.project.schemaVersion === 2) {
      setDesktopProject(result.project);
      setProject(null);
      setSourceRunId(result.runId);
    } else {
      setProject(result.project);
      setDesktopProject(null);
      setSourceRunId(null);
    }
    setSavedId(null);
    setDirty(false);
    setNotes([]);
    setUndoStack([]);
    setRedoStack([]);
    setEvents([]);
    setJob(null);
    setJobId(null);
    setVideoUrl(null);
    setPreviewUrl(null);
    void refreshRuns();
    setProjectRefresh((value) => value + 1);
  };

  const openProject = async (projectId: string) => {
    if (!confirmReplace()) return;
    setError(null);
    try {
      const payload = await api<{ project: AnyJourneyProject; runId?: string }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
      loadProject(payload.project, projectId, payload.runId ?? null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  /**
   * Apply an edit. A coalescing key groups continuous changes (typing a number,
   * dragging a keyframe) into one undo entry: a new snapshot is pushed only
   * when the key changes or the previous edit is older than the window.
   */
  const updateProject = (patch: Partial<JourneyProject>, coalesce?: string | null) => {
    if (!project) return;
    const now = Date.now();
    const previous = lastEdit.current;
    const continues =
      coalesce !== undefined &&
      coalesce !== null &&
      previous !== null &&
      previous.key === coalesce &&
      now - previous.at < 700;
    if (!continues) setUndoStack((stack) => [...stack.slice(-99), project]);
    lastEdit.current = coalesce ? { key: coalesce, at: now } : null;
    setRedoStack([]);
    editVersion.current += 1;
    setProject({ ...project, ...patch });
    setDirty(true);
  };

  /** The same, for a steps array edit, keyed by what actually changed. */
  const updateSteps = (steps: JourneyProject['steps']) => {
    if (!project) return;
    updateProject({ steps }, stepsChangeKey(project.steps, steps));
  };

  /** Append one grounded step from the application map: one undo entry. */
  const addStep = (step: JourneyStep) => {
    if (!project) return;
    updateSteps([...project.steps, step]);
  };

  /** Jump the open editor's timeline to the first step of a named scene. */
  const navigateToScene = (scene: string) => {
    if (!project) return;
    const index = project.steps.findIndex((step) => step.scene === scene);
    if (index >= 0) setSelectedStep(index);
  };

  const toggleExcluded = (identity: string) => {
    setExcluded((current) => {
      const next = new Set(current);
      if (next.has(identity)) next.delete(identity);
      else next.add(identity);
      return next;
    });
  };

  /** Replacing the open project is only allowed with nothing unsaved, or after a confirmation. */
  const confirmReplace = (): boolean => {
    if (!dirty) return true;
    return window.confirm('Discard unsaved changes to the current project?');
  };

  // A closed tab must not silently drop unsaved edits either.
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const updatePresentation = (patch: Partial<JourneyProject['presentation']>) => {
    if (!project) return;
    updateProject(
      { presentation: { ...project.presentation, ...patch } },
      `presentation:${Object.keys(patch).sort().join(',')}`,
    );
  };

  const undo = () => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous || !project) return;
    lastEdit.current = null;
    editVersion.current += 1;
    setUndoStack(undoStack.slice(0, -1));
    setRedoStack([...redoStack, project]);
    setProject(previous);
    setDirty(true);
  };

  const redo = () => {
    const next = redoStack[redoStack.length - 1];
    if (!next || !project) return;
    lastEdit.current = null;
    editVersion.current += 1;
    setRedoStack(redoStack.slice(0, -1));
    setUndoStack([...undoStack, project]);
    setProject(next);
    setDirty(true);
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
    if (!activeProject) return;
    const blob = new Blob([`${JSON.stringify(activeProject, null, 2)}\n`], {
      type: 'application/json',
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${activeProject.name.replace(/[^\w.-]+/g, '-') || 'journey'}.journey.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const importProject = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow importing the same file again after a correction.
    event.target.value = '';
    if (!file) return;
    if (!confirmReplace()) return;
    setError(null);
    try {
      const parsed = safeParseAnyProject(JSON.parse(await file.text()));
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.') || 'project'}: ${issue.message}`)
            .join('; '),
        );
      }
      loadProject(parsed.data, null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const logLines = events
    .filter((event) => event.message)
    .slice(-8)
    .map((event) => event.message as string);

  // Only one job is tracked at a time, so starting another would orphan the
  // first (it keeps running with no cancel control). Controls wait instead.
  const jobRunning = job?.status === 'running';
  const viewedRun = viewedRunId ? runs.find((run) => run.id === viewedRunId) : undefined;
  const activeRunId = viewedRunId ?? job?.result?.runId ?? null;
  const detailForActiveRun = runDetail?.id === activeRunId ? runDetail : null;
  // Only the job result for the shown run may annotate it; a previous run's
  // composition stats must never appear on another video.
  const jobResultForActiveRun =
    job?.result && activeRunId && job.result.runId === activeRunId ? job.result : null;
  const diagnostics = activeRunId
    ? buildDiagnostics({ jobResult: jobResultForActiveRun, runDetail: detailForActiveRun })
    : null;
  const projectScenes = project
    ? [...new Set(project.steps.flatMap((step) => (step.scene ? [step.scene] : [])))]
    : [];
  const previewResult = jobResultForActiveRun?.preview ? jobResultForActiveRun : null;
  const videoJobResult =
    jobResultForActiveRun && !jobResultForActiveRun.preview ? jobResultForActiveRun : null;
  const videoMeta = activeRunId
    ? {
        durationMs:
          detailForActiveRun?.durationMs ?? viewedRun?.durationMs ?? videoJobResult?.durationMs,
        output: detailForActiveRun?.output ?? videoJobResult?.output,
        quality: videoJobResult?.quality,
        cacheHit: videoJobResult?.cacheHit,
      }
    : null;
  const previewMeta = previewResult
    ? {
        durationMs: previewResult.durationMs,
        output: previewResult.output,
        quality: previewResult.quality,
        cacheHit: previewResult.cacheHit,
      }
    : null;

  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-8 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <Logo />
            <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
              From working app to product demonstration.
            </h1>
          </div>
          <span className="rounded-full border border-neutral-800 px-3 py-1 text-xs text-neutral-400">
            local-first · no account required
          </span>
        </header>

        {apiReachable === false && (
          <PanelApiError
            error={apiReachabilityError}
            onRetry={() => void probeApiHealth()}
            retryLabel="Check API again"
          />
        )}

        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-900/60 bg-red-950/30 px-4 py-3 text-sm text-red-300"
          >
            {error}
          </div>
        )}

        {desktopProject ? (
          <DesktopProjectEditor
            project={desktopProject}
            onChange={updateDesktopProject}
            onSave={() => void saveProject()}
            saving={busy === 'save'}
            savedId={savedId}
            sourceRunId={sourceRunId}
          />
        ) : (
          <>
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.1fr_1fr]">
              {/* What the AI planner would send, and where - shown before anything leaves
                  the machine. The endpoint is an origin; the key never reaches the UI. */}
              <SourcePanel
                options={source}
                onChange={(patch) => setSource((current) => ({ ...current, ...patch }))}
                aiInfo={aiInfo}
                busy={busy === 'plan' || jobRunning}
                notes={notes}
                onPlan={() => void planProject()}
              />

              <section aria-labelledby="sequence-heading" className={cardClass}>
                <div className="flex items-center justify-between gap-3">
                  <h2
                    id="sequence-heading"
                    ref={sequenceHeading}
                    tabIndex={-1}
                    className="text-sm font-semibold uppercase tracking-wide text-neutral-400 focus:outline-none"
                  >
                    Demonstration sequence
                  </h2>
                  {project && (
                    <span className="text-xs text-neutral-400">{project.steps.length} steps</span>
                  )}
                </div>
                {project ? (
                  <>
                    <input
                      aria-label="Project name"
                      className={fieldClass}
                      value={project.name}
                      onChange={(event) =>
                        updateProject({ name: event.target.value }, 'project:name')
                      }
                    />
                    <PresentationControls
                      presentation={project.presentation}
                      onChange={updatePresentation}
                    />
                    <PresentationElements
                      presentation={project.presentation}
                      title={project.name}
                      compositionMs={stepTimeline(project.steps).totalMs}
                      onChange={updatePresentation}
                    />
                    <Timeline
                      steps={project.steps}
                      elements={project.presentation.elements}
                      onChange={updateSteps}
                      selectedIndex={selectedStep}
                      onSelect={setSelectedStep}
                    />
                    <StepList steps={project.steps} onChange={updateSteps} />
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
                        disabled={jobRunning}
                        title="Drive the application in a visible browser without saving a video"
                        onClick={() => void startRun('preview')}
                      >
                        Preview run
                      </button>
                      <button
                        type="button"
                        className={primaryButton}
                        disabled={jobRunning}
                        onClick={() => void startRun('record')}
                      >
                        Record {project.presentation.width}×{project.presentation.height}
                      </button>
                      <label
                        className={`flex items-center gap-2 text-xs ${allowConsequential ? 'text-amber-300' : 'text-neutral-400'}`}
                      >
                        <input
                          type="checkbox"
                          checked={allowConsequential}
                          onChange={(event) => setAllowConsequential(event.target.checked)}
                        />
                        Allow purchase/delete actions
                      </label>
                    </div>
                  </>
                ) : (
                  <div className="grid gap-2">
                    <p className="text-sm text-neutral-400">
                      Plan a demonstration from a URL, open a saved project below, or import a
                      project file.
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

            {project && (
              <section className={cardClass}>
                <ApplicationMap
                  key={project.target.url}
                  url={project.target.url}
                  steps={project.steps}
                  excluded={excluded}
                  onToggleExcluded={toggleExcluded}
                  onAddStep={addStep}
                  notes={notes}
                />
              </section>
            )}
          </>
        )}

        {job && <JobPanel job={job} logLines={logLines} onCancel={() => void cancelJob()} />}

        {(videoUrl || previewUrl) && (
          <VideoPanel
            videoUrl={videoUrl}
            videoFormat={videoFormat}
            previewUrl={previewUrl}
            previewFormat={previewFormat}
            meta={videoMeta}
            previewMeta={previewMeta}
            diagnostics={diagnostics}
            reExportRunId={activeRunId}
            busy={jobRunning}
            onReExport={(runId) => void startExport(runId, { useCurrentStage: true })}
            onPreviewDraft={(runId) =>
              void startExport(runId, { quality: 'draft', useCurrentStage: true })
            }
          />
        )}

        {activeRunId && (
          <RunIntelligencePanel
            key={activeRunId}
            runId={activeRunId}
            scenes={projectScenes}
            busy={jobRunning}
            onNavigateScene={navigateToScene}
            onRunUpdated={() => void refreshRuns()}
          />
        )}

        <SessionsPanel
          refreshKey={projectRefresh}
          busy={jobRunning}
          onOpen={openSession}
          onError={setError}
        />

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <RunsPanel
            runs={runs}
            exportFormat={exportFormat}
            busy={jobRunning}
            onExportFormat={setExportFormat}
            onRefresh={() => void refreshRuns()}
            onPlay={(run) => {
              setViewedRunId(run.id);
              setPreviewUrl(null);
              setVideoUrl(`/api/runs/${encodeURIComponent(run.id)}/video?t=${Date.now()}`);
              setVideoFormat(formatFromPath(run.video) ?? 'mp4');
            }}
            onExport={(runId) => void startExport(runId)}
            onPreviewDraft={(runId) => void startExport(runId, { quality: 'draft' })}
          />

          <section aria-labelledby="saved-heading" className={cardClass}>
            <h2
              id="saved-heading"
              className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
            >
              Saved projects
            </h2>
            <ProjectsPanel
              refreshKey={projectRefresh}
              onOpen={(id) => void openProject(id)}
              onDeleted={(id) => {
                if (savedId !== id) return;
                projectEpoch.current += 1;
                setSavedId(null);
              }}
            />
          </section>
        </div>

        <BatchPanel runs={runs} />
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
