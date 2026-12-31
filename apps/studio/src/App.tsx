import {
  safeParseAnyProject,
  stepTimeline,
  type AnyJourneyProject,
  type DesktopProject,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type { ClipRetentionRule, ClipRetentionSetting } from '@shared/clip-retention';
import type {
  ClipCleanupResponse,
  CreateRunResponse,
  ExportResponse,
  HealthCapabilities,
  HealthResponse,
  JobEvent,
  JobSummary,
  OpenSessionResponse,
  PlanJobResponse,
  RetryRunRequest,
  RunSummary,
  SignalDemoResponse,
  StoredProjectSummary,
} from '@shared/types';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CaptionListEditor } from '@/components/CaptionListEditor';
import { JobPanel } from '@/components/JobPanel';
import { ApplicationMap } from '@/components/ApplicationMap';
import { DesktopProjectEditor } from '@/components/DesktopProjectEditor';
import { DriftWorkspace } from '@/components/DriftWorkspace';
import { ExportPresetPicker } from '@/components/ExportPresetPicker';
import { SessionsPanel } from '@/components/SessionsPanel';
import { ProjectsPanel } from '@/components/ProjectsPanel';
import { Logo } from '@/components/Logo';
import { PresentationControls } from '@/components/PresentationControls';
import { PresentationElements } from '@/components/PresentationElements';
import { RunsPanel } from '@/components/RunsPanel';
import { SourcePanel, type SourceOptions } from '@/components/SourcePanel';
import { StartScreen } from '@/components/StartScreen';
import { StepList } from '@/components/StepList';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Timeline } from '@/components/Timeline';
import { VideoPanel } from '@/components/VideoPanel';
import { useJobStream } from '@/hooks/useJobStream';
import { useTheme } from '@/hooks/useTheme';
import { api, postJson } from '@/lib/api';
import { readClipRetention, writeClipRetention } from '@/lib/clip-retention';
import { exportPresetPatch, type ExportFormat, type NamedExportPreset } from '@/lib/export-presets';
import type { MapSnapshot } from '@/lib/app-map';
import { loadSavedPlanning, planningUrlKey, saveSavedPlanning } from '@/lib/planning-store';
import { stepsChangeKey } from '@/lib/steps';
import { errorMessage } from '@/lib/utils';

const primaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'min-h-9 w-full rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const cardClass = 'grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-4 sm:p-5';

/** One undoable editor snapshot: the project and its paired export container. */
interface EditorSnapshot {
  project: JourneyProject;
  exportFormat: ExportFormat;
}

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
  const [exportFormat, setExportFormat] = useState<ExportFormat>('mp4');
  const [view, setView] = useState<'studio' | 'drift'>('studio');
  /** Mirrors the CLI's --allow-consequential-actions, off by default. */
  const [allowConsequential, setAllowConsequential] = useState(false);

  const [project, setProject] = useState<JourneyProject | null>(null);
  /** Version 2 desktop project (ADR 0009); mutually exclusive with `project`. */
  const [desktopProject, setDesktopProject] = useState<DesktopProject | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  /** Projected run whose stored project a desktop save also updates. */
  const [sourceRunId, setSourceRunId] = useState<string | null>(null);
  /** Run whose recorded frames feed the timeline preview and scene thumbnails. */
  const [previewRunId, setPreviewRunId] = useState<string | null>(null);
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

  const [busy, setBusy] = useState<'plan' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [projectRefresh, setProjectRefresh] = useState(0);
  /** Bumped when a full or clip export finishes, so export status re-checks. */
  const [exportRefresh, setExportRefresh] = useState(0);
  /** Browser-saved automatic clip retention rule; off by default. */
  const [clipRetention, setClipRetention] = useState<ClipRetentionSetting>(() =>
    readClipRetention(browserStorage()),
  );
  const changeClipRetention = (setting: ClipRetentionSetting) => {
    setClipRetention(setting);
    writeClipRetention(browserStorage(), setting);
  };
  const [aiInfo, setAiInfo] = useState<HealthResponse['ai'] | null>(null);
  const [capabilities, setCapabilities] = useState<HealthCapabilities | null>(null);
  const [resumableJob, setResumableJob] = useState<JobSummary | null>(null);
  const [signalLoading, setSignalLoading] = useState(false);
  const [undoStack, setUndoStack] = useState<EditorSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<EditorSnapshot[]>([]);
  /** The last continuous edit, so its changes share one undo entry. */
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  /** Targets excluded from the next plan, chosen in the application map. */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  /** Set when "Record URL" requests an automatic recording after planning. */
  const pendingRecord = useRef(false);
  /** Kind of the job currently streamed, so only a new recording links preview frames. */
  const activeJobKind = useRef<JobSummary['kind'] | null>(null);
  /** Latest startRun for callbacks created before startRun is declared. */
  const startRunRef = useRef<(kind: 'record', targetProject: JourneyProject) => Promise<void>>(
    async () => {},
  );
  /** Last mapped application for the current source URL, restored from storage. */
  const [discovery, setDiscovery] = useState<MapSnapshot | null>(null);
  /** Latest exclusions for async discovery completion, before its render lands. */
  const excludedRef = useRef<Set<string>>(new Set());
  const planningUrl = source.url.trim();
  const { preference: themePreference, choose: chooseTheme } = useTheme();

  // The map and exclusions belong to one application URL and are restored
  // after a reload, a project switch or reopening Studio. Explanations from a
  // previous URL's plan must not stay above the new application's map.
  useEffect(() => {
    const saved = loadSavedPlanning(browserStorage(), planningUrl);
    const restored = new Set(saved?.excluded ?? []);
    excludedRef.current = restored;
    setDiscovery(saved?.discovery ?? null);
    setExcluded(restored);
    setNotes([]);
  }, [planningUrl]);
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

  const refreshResumableJob = useCallback(async () => {
    try {
      const payload = await api<{ jobs: JobSummary[] }>('/api/jobs');
      setResumableJob(payload.jobs.find((candidate) => candidate.status === 'running') ?? null);
    } catch {
      // Resume is an optional convenience; the start screen still works.
    }
  }, []);

  useEffect(() => {
    void refreshRuns();
    void refreshResumableJob();
  }, [refreshRuns, refreshResumableJob]);

  // What the AI planner would send, and where - shown before anything leaves
  // the machine. The endpoint is an origin; the key never reaches the UI.
  useEffect(() => {
    void (async () => {
      try {
        const health = await api<HealthResponse>('/api/health');
        setAiInfo(health.ai ?? null);
        setCapabilities(health.capabilities ?? null);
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
      void refreshResumableJob();
      // A finished plan loads into the editor. A failed or cancelled plan keeps
      // its job panel (with the error) so the reason stays visible.
      const planResult = event.result?.plan;
      if (planResult) {
        const autoRecord = pendingRecord.current;
        pendingRecord.current = false;
        projectEpoch.current += 1;
        editVersion.current = 0;
        setProject(planResult.project);
        setDesktopProject(null);
        setSavedId(null);
        setSourceRunId(null);
        setPreviewRunId(null);
        setNotes(planResult.notes);
        setDirty(false);
        setUndoStack([]);
        setRedoStack([]);
        setVideoUrl(null);
        setJob(null);
        setJobId(null);
        setEvents([]);
        // Move keyboard focus to the result so it is announced and editable.
        requestAnimationFrame(() => sequenceHeading.current?.focus());
        // "Record URL" records as soon as the plan is ready.
        if (autoRecord) void startRunRef.current('record', planResult.project);
        return;
      }
      pendingRecord.current = false;
      setViewedRunId(null);
      if (event.result?.runId) {
        if (activeJobKind.current === 'record') setPreviewRunId(event.result.runId);
        const clipFile = event.result.clipFile;
        setVideoUrl(
          clipFile
            ? `/api/runs/${encodeURIComponent(event.result.runId)}/clips/${encodeURIComponent(clipFile)}`
            : `/api/runs/${encodeURIComponent(event.result.runId)}/video?t=${Date.now()}`,
        );
        setVideoFormat(formatFromPath(clipFile ?? event.result.videoPath) ?? 'mp4');
      }
      if (activeJobKind.current === 'export') setExportRefresh((value) => value + 1);
      void refreshRuns();
    },
    [refreshRuns, refreshResumableJob],
  );

  useJobStream(jobId, handleJobEvent);

  const startJob = (kind: JobSummary['kind'], jobIdFromServer: string) => {
    activeJobKind.current = kind;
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

  const planProject = async (override?: { url: string }) => {
    if (!override && !confirmReplace()) return;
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
        url: override?.url ?? source.url,
        goal: source.goal.trim() || undefined,
        mode: source.mode,
        // Only exclusions chosen for this very application apply.
        ...(!override && planningUrl && excluded.size > 0 ? { exclude: [...excluded] } : {}),
        ...(maxPages === undefined ? {} : { maxPages }),
        ...(maxDepth === undefined ? {} : { maxDepth }),
        ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      });
      startJob('plan', response.jobId);
    } catch (cause) {
      pendingRecord.current = false;
      setError(errorMessage(cause));
    } finally {
      setBusy((current) => (current === 'plan' ? null : current));
    }
  };

  const startRun = async (
    kind: 'preview' | 'record',
    targetProject: JourneyProject | null = project,
  ) => {
    if (!targetProject) return;
    setError(null);
    try {
      const response = await postJson<CreateRunResponse>('/api/runs', {
        project: targetProject,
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
  startRunRef.current = startRun;

  const recordFromUrl = async () => {
    if (!confirmReplace()) return;
    if (capabilities && (!capabilities.recording.ready || !capabilities.export.ready)) {
      return;
    }
    pendingRecord.current = true;
    await planProject();
  };

  const resumeJob = (summary: JobSummary) => {
    setError(null);
    setViewedRunId(null);
    setResumableJob(null);
    setEvents([]);
    setVideoUrl(null);
    activeJobKind.current = summary.kind;
    setJob(summary);
    setJobId(summary.id);
  };

  const startExport = async (runId: string) => {
    setError(null);
    try {
      // When the edited project belongs to this run, re-export with its current
      // presentation (transitions, pacing, captions, overlays). A different run
      // shown from the Runs panel keeps its stored presentation.
      const includePresentation =
        project !== null &&
        (runId === previewRunId || runId === sourceRunId || runId === job?.result?.runId);
      const response = await postJson<ExportResponse>(
        `/api/runs/${encodeURIComponent(runId)}/export`,
        {
          theme: source.theme,
          pace: source.pace,
          format: exportFormat,
          ...(includePresentation ? { presentation: project.presentation } : {}),
        },
      );
      startJob('export', response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const startClipExport = async (clip: { startMs: number; endMs: number }) => {
    if (!previewRunId || !project) return;
    setError(null);
    try {
      const response = await postJson<ExportResponse>(
        `/api/runs/${encodeURIComponent(previewRunId)}/export-clip`,
        {
          theme: source.theme,
          pace: source.pace,
          format: exportFormat,
          presentation: project.presentation,
          startMs: clip.startMs,
          endMs: clip.endMs,
        },
      );
      startJob('export', response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const clearRemovedClipVideo = (runId: string, removedFiles: readonly string[]) => {
    if (removedFiles.length === 0) return;
    const prefix = `/api/runs/${encodeURIComponent(runId)}/clips/`;
    const removed = new Set(removedFiles);
    setVideoUrl((current) =>
      current !== null && current.startsWith(prefix) && removed.has(current.slice(prefix.length))
        ? null
        : current,
    );
  };

  const runClipAction = async (
    runId: string,
    action: 'cleanup' | 'retention',
    body: unknown,
  ): Promise<ClipCleanupResponse> => {
    setError(null);
    try {
      const result = await postJson<ClipCleanupResponse>(
        `/api/runs/${encodeURIComponent(runId)}/clips/${action}`,
        body,
      );
      // A deleted clip can no longer play in the video panel. Keep the panel
      // when every removal failed or a kept clip is still displayed.
      clearRemovedClipVideo(runId, result.removedFiles);
      return result;
    } catch (cause) {
      setError(errorMessage(cause));
      throw cause;
    }
  };

  const cleanupClips = (runId: string) => runClipAction(runId, 'cleanup', {});
  const applyClipRetention = (runId: string, rule: ClipRetentionRule) =>
    runClipAction(runId, 'retention', rule);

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
      // The source URL drives the pre-plan map and replanning; keep it in
      // step with the project that is now open.
      setSource((current) =>
        current.url === next.target.url ? current : { ...current, url: next.target.url },
      );
    }
    setSavedId(id);
    setSourceRunId(runId);
    setPreviewRunId(runId);
    setDirty(false);
    setNotes([]);
    setUndoStack([]);
    setRedoStack([]);
    setEvents([]);
    setJob(null);
    setJobId(null);
    setVideoUrl(null);
  };

  const openRunProject = async (runId: string, stepIndex?: number) => {
    if (!confirmReplace()) return;
    setError(null);
    try {
      const payload = await api<{ project: JourneyProject }>(
        `/api/runs/${encodeURIComponent(runId)}/project`,
      );
      loadProject(payload.project, null, runId);
      if (stepIndex !== undefined) setSelectedStep(stepIndex);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const retryRun = async (runId: string, options?: RetryRunRequest) => {
    setError(null);
    setViewedRunId(null);
    try {
      const payload: RetryRunRequest = {};
      if (options?.confirmFreshReplay === true) payload.confirmFreshReplay = true;
      if (options?.allowConsequentialActions === true) payload.allowConsequentialActions = true;
      if (options?.confirmRenewedPermissions === true) payload.confirmRenewedPermissions = true;
      const response = await postJson<CreateRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/retry`,
        payload,
      );
      startJob('record', response.jobId);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const replanRun = async (runId: string) => {
    if (!confirmReplace()) return;
    setError(null);
    try {
      const payload = await api<{ project: JourneyProject }>(
        `/api/runs/${encodeURIComponent(runId)}/project`,
      );
      loadProject(payload.project, null);
      await planProject({ url: payload.project.target.url });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const trySignal = async () => {
    if (!confirmReplace()) return;
    setSignalLoading(true);
    setError(null);
    try {
      const payload = await api<SignalDemoResponse>('/api/demo/signal');
      loadProject(payload.project, null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSignalLoading(false);
    }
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
      setPreviewRunId(result.runId);
    } else {
      setProject(result.project);
      setDesktopProject(null);
      setSourceRunId(null);
      setPreviewRunId(null);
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

  const handleProjectDeleted = (projectId: string) => {
    if (savedId !== projectId) return;
    projectEpoch.current += 1;
    setSavedId(null);
  };

  /**
   * Apply an edit. A coalescing key groups continuous changes (typing a number,
   * dragging a keyframe) into one undo entry: a new snapshot is pushed only
   * when the key changes or the previous edit is older than the window.
   */
  const updateProject = (
    patch: Partial<JourneyProject>,
    coalesce?: string | null,
    nextExportFormat?: ExportFormat,
  ) => {
    if (!project) return;
    const now = Date.now();
    const previous = lastEdit.current;
    const continues =
      coalesce !== undefined &&
      coalesce !== null &&
      previous !== null &&
      previous.key === coalesce &&
      now - previous.at < 700;
    if (!continues) setUndoStack((stack) => [...stack.slice(-99), { project, exportFormat }]);
    lastEdit.current = coalesce ? { key: coalesce, at: now } : null;
    setRedoStack([]);
    editVersion.current += 1;
    setProject({ ...project, ...patch });
    if (nextExportFormat) setExportFormat(nextExportFormat);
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

  const toggleExcluded = (identity: string) => {
    const next = new Set(excluded);
    if (next.has(identity)) next.delete(identity);
    else next.add(identity);
    excludedRef.current = next;
    setExcluded(next);
    if (discovery) {
      saveSavedPlanning(browserStorage(), planningUrl, discovery, [...next]);
    }
  };

  const handleDiscovered = (url: string, result: MapSnapshot) => {
    if (planningUrlKey(url) !== planningUrlKey(source.url)) return;
    setDiscovery(result);
    saveSavedPlanning(browserStorage(), source.url, result, [...excludedRef.current]);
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

  const updatePresentation = (
    patch: Partial<JourneyProject['presentation']>,
    coalesce?: string | null,
  ) => {
    if (!project) return;
    updateProject(
      { presentation: { ...project.presentation, ...patch } },
      coalesce === undefined ? `presentation:${Object.keys(patch).sort().join(',')}` : coalesce,
    );
  };

  /**
   * A named export preset is one atomic undo entry: the stage shape and the
   * Studio export format change together, and both are restored by undo/redo.
   */
  const applyNamedExportPreset = (preset: NamedExportPreset) => {
    if (!project) return;
    updateProject(
      { presentation: { ...project.presentation, ...exportPresetPatch(preset) } },
      null,
      preset.format,
    );
  };

  const undo = () => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous || !project) return;
    lastEdit.current = null;
    editVersion.current += 1;
    setUndoStack(undoStack.slice(0, -1));
    setRedoStack([...redoStack, { project, exportFormat }]);
    setProject(previous.project);
    setExportFormat(previous.exportFormat);
    setDirty(true);
  };

  const redo = () => {
    const next = redoStack[redoStack.length - 1];
    if (!next || !project) return;
    lastEdit.current = null;
    editVersion.current += 1;
    setRedoStack(redoStack.slice(0, -1));
    setUndoStack([...undoStack, { project, exportFormat }]);
    setProject(next.project);
    setExportFormat(next.exportFormat);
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
  const recoverableRuns = runs.filter((run) => run.recoverable === true);

  return (
    <main className="min-h-screen bg-canvas text-ink">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-8 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <Logo />
            <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
              From working app to product demonstration.
            </h1>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <nav aria-label="Workspace view" className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={view === 'studio'}
                className={view === 'studio' ? primaryButton : secondaryButton}
                onClick={() => setView('studio')}
              >
                Studio
              </button>
              <button
                type="button"
                aria-pressed={view === 'drift'}
                className={view === 'drift' ? primaryButton : secondaryButton}
                onClick={() => setView('drift')}
              >
                Drift workspace
              </button>
            </nav>
            <ThemeToggle preference={themePreference} onChoose={chooseTheme} />
            <span className="rounded-full border border-line px-3 py-1 text-xs text-muted">
              local-first · no account required
            </span>
          </div>
        </header>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {error}
          </div>
        )}

        <input
          ref={importInput}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(event) => void importProject(event)}
        />

        {view === 'drift' ? (
          <DriftWorkspace runs={runs} onRunsChanged={refreshRuns} />
        ) : desktopProject ? (
          <DesktopProjectEditor
            project={desktopProject}
            onChange={updateDesktopProject}
            onSave={() => void saveProject()}
            saving={busy === 'save'}
            savedId={savedId}
            sourceRunId={sourceRunId}
          />
        ) : project ? (
          <>
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.1fr_1fr]">
              <div className="grid min-w-0 gap-6">
                <SourcePanel
                  options={source}
                  onChange={(patch) => setSource((current) => ({ ...current, ...patch }))}
                  aiInfo={aiInfo}
                  busy={busy === 'plan' || jobRunning}
                  notes={notes}
                  onPlan={() => void planProject()}
                />
                <section className={cardClass}>
                  <ApplicationMap
                    key={planningUrlKey(planningUrl)}
                    url={planningUrl}
                    discovery={discovery}
                    onDiscovery={(result) => handleDiscovered(planningUrl, result)}
                    canAddSteps={Boolean(project)}
                    steps={project?.steps ?? []}
                    excluded={excluded}
                    onToggleExcluded={toggleExcluded}
                    onAddStep={addStep}
                    notes={notes}
                  />
                </section>
              </div>

              <section aria-labelledby="sequence-heading" className={cardClass}>
                <div className="flex items-center justify-between gap-3">
                  <h2
                    id="sequence-heading"
                    ref={sequenceHeading}
                    tabIndex={-1}
                    className="text-sm font-semibold uppercase tracking-wide text-muted focus:outline-none"
                  >
                    Demonstration sequence
                  </h2>
                  {project && (
                    <span className="text-xs text-muted">{project.steps.length} steps</span>
                  )}
                </div>
                <input
                  aria-label="Project name"
                  className={fieldClass}
                  value={project.name}
                  onChange={(event) => updateProject({ name: event.target.value }, 'project:name')}
                />
                <ExportPresetPicker
                  presentation={project.presentation}
                  format={exportFormat}
                  onApply={applyNamedExportPreset}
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
                <CaptionListEditor
                  elements={project.presentation.elements ?? []}
                  compositionMs={stepTimeline(project.steps).totalMs}
                  onChange={(elements, coalesce) =>
                    updatePresentation(
                      { elements: elements.length === 0 ? undefined : elements.slice(0, 40) },
                      coalesce,
                    )
                  }
                />
                <Timeline
                  steps={project.steps}
                  elements={project.presentation.elements}
                  presentation={project.presentation}
                  previewTheme={source.theme}
                  previewPace={source.pace}
                  exportFormat={exportFormat}
                  onReExport={(runId) => void startExport(runId)}
                  onExportClip={(clip) => void startClipExport(clip)}
                  onCleanupClips={(runId) => cleanupClips(runId)}
                  clipRetention={clipRetention}
                  onClipRetentionChange={changeClipRetention}
                  onApplyClipRetention={applyClipRetention}
                  exporting={jobRunning}
                  exportStateKey={exportRefresh}
                  runId={previewRunId}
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
                    className={`flex items-center gap-2 text-xs ${allowConsequential ? 'text-warning' : 'text-muted'}`}
                  >
                    <input
                      type="checkbox"
                      checked={allowConsequential}
                      onChange={(event) => setAllowConsequential(event.target.checked)}
                    />
                    Allow purchase/delete actions
                  </label>
                </div>
              </section>
            </div>
          </>
        ) : (
          <StartScreen
            url={source.url}
            onUrlChange={(url) => setSource((current) => ({ ...current, url }))}
            onRecordUrl={() => void recordFromUrl()}
            onPlanUrl={() => void planProject()}
            capabilities={capabilities}
            busy={busy === 'plan' || jobRunning}
            loadingSignal={signalLoading}
            onTrySignal={() => void trySignal()}
            onImport={() => importInput.current?.click()}
            refreshKey={projectRefresh}
            onOpenProject={(id) => void openProject(id)}
            onDeletedProject={handleProjectDeleted}
            runningJob={resumableJob}
            onResumeJob={resumeJob}
            recoverableRuns={recoverableRuns}
            onResumeRun={(runId) => void startExport(runId)}
            planningUrl={planningUrl}
            discovery={discovery}
            excluded={excluded}
            onDiscovery={(url, result) => handleDiscovered(url, result)}
            onToggleExcluded={toggleExcluded}
          />
        )}

        {job && <JobPanel job={job} logLines={logLines} onCancel={() => void cancelJob()} />}

        {videoUrl && (
          <VideoPanel
            videoUrl={videoUrl}
            videoFormat={videoFormat}
            meta={
              viewedRun
                ? { durationMs: viewedRun.durationMs ?? undefined }
                : job?.result
                  ? { durationMs: job.result.durationMs, output: job.result.output }
                  : null
            }
            reExportRunId={
              viewedRunId ?? (job?.result?.clipFile ? null : (job?.result?.runId ?? null))
            }
            onReExport={(runId) => void startExport(runId)}
          />
        )}

        {view === 'studio' && (
          <SessionsPanel
            refreshKey={projectRefresh}
            busy={jobRunning}
            onOpen={openSession}
            onError={setError}
          />
        )}

        <div
          className={`grid grid-cols-1 items-start gap-6 ${activeProject ? 'lg:grid-cols-2' : ''}`}
        >
          <RunsPanel
            runs={runs}
            exportFormat={exportFormat}
            busy={jobRunning}
            onExportFormat={setExportFormat}
            onRefresh={() => void refreshRuns()}
            onPlay={(run) => {
              setViewedRunId(run.id);
              setVideoUrl(`/api/runs/${encodeURIComponent(run.id)}/video?t=${Date.now()}`);
              setVideoFormat(formatFromPath(run.video) ?? 'mp4');
            }}
            onExport={(runId) => void startExport(runId)}
            onRetry={(runId, options) => void retryRun(runId, options)}
            onOpenProject={(runId, stepIndex) => void openRunProject(runId, stepIndex)}
            onReplan={(runId) => void replanRun(runId)}
          />

          {activeProject && (
            <section aria-labelledby="saved-heading" className={cardClass}>
              <h2
                id="saved-heading"
                className="text-sm font-semibold uppercase tracking-wide text-muted"
              >
                Saved projects
              </h2>
              <ProjectsPanel
                refreshKey={projectRefresh}
                onOpen={(id) => void openProject(id)}
                onDeleted={handleProjectDeleted}
              />
            </section>
          )}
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

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
