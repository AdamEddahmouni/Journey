/** API contract shared by the Studio server and the Studio UI. */
import type {
  BaselineReviewRecord,
  DriftBaseline,
  DriftComparison,
  DriftMask,
  DriftRepairCandidates,
  DriftRepairHistoryRecord,
  DriftRepairProposal,
  DriftRepairRevalidation,
  ExportSettingArea as CoreExportSettingArea,
  PlanTimings,
  RecordingOptionsSnapshot,
  RecoveryPlan,
  RegenerationPlan,
  RegenerationRecord,
  RegenerationTimings,
  RunFailure,
  VisualComparison,
} from '@journey/core';
import type { AnyJourneyProject, JourneyProject, Presentation } from '@journey/protocol';

export interface CapabilityStatus {
  ready: boolean;
  detail: string;
  hint: string;
}

export interface HealthCapabilities {
  recording: CapabilityStatus;
  export: CapabilityStatus;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  /** AI planner configuration, origin only - never the key or full URL. */
  ai?: { configured: boolean; endpoint: string | null; local: boolean } | undefined;
  /** Local environment checks shown as warnings on the start screen. */
  capabilities?: HealthCapabilities | undefined;
}

export interface SignalDemoResponse {
  project: JourneyProject;
}

export interface SessionResponse {
  token: string;
}

export type JobKind = 'plan' | 'preview' | 'record' | 'export' | 'regenerate';
export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type Pace = 'fast' | 'normal' | 'slow';

export interface JobEvent {
  type: 'progress' | 'log' | 'done';
  message?: string | undefined;
  /** 0..1 */
  progress?: number | undefined;
  status?: JobStatus | undefined;
  result?: JobResult | undefined;
  error?: string | undefined;
}

export interface JobResult {
  runId?: string | undefined;
  runDir?: string | undefined;
  videoPath?: string | null | undefined;
  durationMs?: number | undefined;
  frames?: number | undefined;
  /** Encoded output properties, when the job produced a video. */
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
  /** Container file name of an exported clip inside the run directory. */
  clipFile?: string | undefined;
  /** Run-clock range of an exported clip. */
  clip?: { startMs: number; endMs: number } | undefined;
  /** A completed planning job's result, ready to load into the editor. */
  plan?: PlanResponse | undefined;
}

export interface JobSummary {
  id: string;
  kind: JobKind;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  progress: number;
  message: string | null;
  result: JobResult | null;
  error: string | null;
}

export interface RunSummary {
  id: string;
  status: string;
  createdAt: string;
  video: string | null;
  durationMs: number | null;
  frames: number;
  /** `desktop` for a projected agent session (ADR 0009). */
  source?: 'browser' | 'desktop' | undefined;
  /** Capture finished but a video still needs an export to complete the run. */
  recoverable?: boolean | undefined;
  /** Structured failure for a failed or cancelled run. */
  failure?: RunFailure | undefined;
  /** Safe recovery options and blocked actions for that failure. */
  recovery?: RecoveryPlan | undefined;
  /** Effective safe recording options stored by the original run, when present. */
  recording?: RecordingOptionsSnapshot | undefined;
}

export interface SessionSummary {
  /** Run directory name that holds this session recording or projection. */
  id: string;
  sessionId: string;
  instruction: string;
  platform: 'windows' | 'macos' | 'linux';
  createdAt: string;
  outcome?: 'completed' | 'stopped' | 'failed' | undefined;
  /** True when the run already contains a projected demo.journey.json. */
  projected: boolean;
  steps: number;
  frames: number;
  redactedEntries: number;
  video: string | null;
}

export interface OpenSessionResponse {
  project: AnyJourneyProject;
  runId: string;
}

export interface StoredProjectSummary {
  id: string;
  name: string;
  savedAt: string;
  /** Projected desktop run whose saved edits this project is linked to. */
  runId?: string | undefined;
}

export interface PlanRequest {
  url: string;
  goal?: string | undefined;
  mode: 'automatic' | 'ai';
  /** Serialized step targets to leave out of the plan (the application map). */
  exclude?: string[] | undefined;
}

export interface PlanResponse {
  project: JourneyProject;
  planner: string;
  notes: string[];
  /** Local planning phase timings; absent only from older payloads. */
  timings?: PlanTimings | undefined;
}

export type StudioProject = AnyJourneyProject;

/** Accepted planning request: follow the job, then read its `plan` result. */
export interface PlanJobResponse {
  jobId: string;
}

export interface DiscoverRequest {
  url: string;
}

export interface CreateRunRequest {
  project: JourneyProject;
  kind: 'preview' | 'record';
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  allowConsequentialActions?: boolean | undefined;
}

export interface CreateRunResponse {
  jobId: string;
}

/**
 * Retry request body. Fresh replay keeps safe recording options from the run
 * snapshot, but never inherits consequential-action permission: renewing it
 * requires both fields explicitly, and the server refuses a grant without
 * confirmation.
 */
export interface RetryRunRequest {
  confirmFreshReplay?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  confirmRenewedPermissions?: boolean | undefined;
}

export interface ExportRequest {
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  /** Container for the re-export; MP4 when omitted. */
  format?: 'mp4' | 'webm' | 'gif' | undefined;
  fps?: number | undefined;
  /** Complete presentation override applied without recapturing the run. */
  presentation?: Presentation | undefined;
}

export interface ExportResponse {
  jobId: string;
}

/** A scene span derived from recorded timeline event labels. */
export interface RecordedSceneSpan {
  scene: string | null;
  startMs: number;
  endMs: number;
}

/** Recorded frames available for timeline preview and scene thumbnails. */
export interface RunFramesResponse {
  durationMs: number;
  frames: Array<{ file: string; tMs: number }>;
  /** Recorded scene spans present only when timeline events carry scene labels. */
  scenes?: RecordedSceneSpan[];
  /**
   * Planned composition length used by the export compositor and the composed
   * preview (run clock, including the final hold). Present when the run has a
   * valid timeline and frames.
   */
  compositionDurationMs?: number;
}

/** One composed preview frame rendered from a run with the current edits. */
export interface PreviewFrameRequest {
  /** Complete presentation override; omitted uses the run's stored project. */
  presentation?: Presentation | undefined;
  /** Output theme override, matching the re-export request. */
  theme?: 'light' | 'dark' | undefined;
  /** Demonstration pace override, matching the re-export request. */
  pace?: Pace | undefined;
  /** Run-clock time to render, in milliseconds. */
  tMs: number;
}

/** A batch of run-clock times rendered with one shared composition pipeline. */
export interface PreviewFramesRequest {
  presentation?: Presentation | undefined;
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  timesMs: number[];
}

export interface PreviewFramesResponse {
  frames: PreviewFrameResponse[];
}

/** Fit and placement check for one caption visible in a preview frame. */
export interface PreviewCaptionCheck {
  id: string;
  text: string;
  /** Text actually drawn; ends with an ellipsis when it does not fit. */
  renderedText: string;
  fits: boolean;
  /** True when the drawn caption stays inside the 80% title-safe area. */
  insideTitleSafe: boolean;
}

export interface PreviewFrameResponse {
  /** JPEG preview encoded as a data URL. */
  image: string;
  width: number;
  height: number;
  /** Full output stage size the preview represents. */
  stage: { width: number; height: number };
  /** Planned composition length on the run clock (an export may round up to whole frames). */
  durationMs: number;
  tMs: number;
  /** Active scene transition at this time, with linear blend progress. */
  transition: { kind: 'fade' | 'wipe' | 'dip'; progress: number } | null;
  /** Presentation elements visible at this time. */
  elements: Array<{ id: string; kind: string; text: string | null }>;
  /** Planned camera after camera pacing is applied. */
  camera: { zoom: number };
  /** Planned cursor after cursor pacing is applied. */
  cursor: { x: number; y: number; opacity: number };
  /** Active captions with measured fit and title-safe placement checks. */
  captions: PreviewCaptionCheck[];
}

/** Areas of the export settings that can differ from the last export. */
export type ExportSettingArea = CoreExportSettingArea;

export interface ExportStateRequest {
  presentation?: Presentation | undefined;
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  format?: 'mp4' | 'webm' | 'gif' | undefined;
}

export interface ExportStateResponse {
  lastExport: {
    exportedAt: string;
    format: 'mp4' | 'webm' | 'gif';
    theme: 'light' | 'dark';
    pace: Pace;
    fps: number;
    motion: 'smooth' | 'none';
    width: number;
    height: number;
  } | null;
  matches: boolean;
  changes: ExportSettingArea[];
}

export interface ExportClipRequest {
  presentation?: Presentation | undefined;
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  format?: 'mp4' | 'webm' | 'gif' | undefined;
  /** Run-clock clip bounds, in milliseconds. */
  startMs: number;
  endMs: number;
}

/** One exported clip file stored inside a run directory. */
export interface ExportedClipSummary {
  file: string;
  bytes: number;
}

export interface RunClipsResponse {
  clips: ExportedClipSummary[];
  totalBytes: number;
}

export interface ClipCleanupResponse {
  removed: number;
  bytes: number;
  failed: number;
  /** Base names of clips actually removed, in removal order. */
  removedFiles: string[];
}

export interface ApiError {
  error: string;
}

export interface DriftBaselineSummary {
  id: string;
  createdAt: string;
  sourceRunId: string | null;
  digest: string;
  stepCount: number;
  maskedAreaRatio: number;
  appRevision: string | null;
  browserVersion: string | null;
  presentation: DriftBaseline['metadata']['presentation'];
  reviewCount: number;
  lastReviewedAt: string | null;
  canRollback: boolean;
}

export interface DriftBaselineCreateRequest {
  baselineId: string;
  runId: string;
  masks?: DriftMask[] | undefined;
}

export interface DriftBaselineListResponse {
  baselines: DriftBaselineSummary[];
}

export interface DriftRepairHistoryEntry {
  outputId: string;
  projectName: string | null;
  repairs: DriftRepairHistoryRecord[];
}

export interface DriftBaselineDetailResponse {
  baseline: DriftBaseline;
  summary: DriftBaselineSummary;
  history: BaselineReviewRecord[];
  canRollback: boolean;
  repairs: DriftRepairHistoryEntry[];
}

export interface DriftCompareRequest {
  runId: string;
  masks?: DriftMask[] | undefined;
}

export interface DriftStepVisual {
  stepId: string;
  candidateStepId: string | null;
  beforeUrl: string | null;
  afterUrl: string | null;
  width: number | null;
  height: number | null;
  visual: VisualComparison | null;
  error: string | null;
}

export interface DriftCompareResponse {
  baselineId: string;
  runId: string;
  comparison: DriftComparison;
  visuals: DriftStepVisual[];
}

export interface DriftRepairPreviewRequest {
  runId: string;
  /** Step id in the candidate run's project. */
  stepId: string;
  /** Baseline step id, for observed-failure lookup when ids differ. */
  baselineStepId?: string | undefined;
  target?: unknown;
  url?: string | undefined;
  reason?: string | undefined;
}

export interface DriftRepairPreviewResponse {
  proposal: DriftRepairProposal;
}

export interface DriftRepairApplyRequest {
  runId: string;
  proposal: DriftRepairProposal;
  reviewer?: string | undefined;
  confirmApply?: boolean | undefined;
}

export interface DriftRepairApplyResponse {
  outputId: string;
  projectName: string;
  project: JourneyProject;
  proposal: DriftRepairProposal;
  backupFile: string | null;
  historyRecord: DriftRepairHistoryRecord;
  repairCount: number;
  /** Present when a candidate proposal was revalidated immediately before apply. */
  revalidation?: DriftRepairRevalidation | undefined;
}

export interface DriftRepairDiscoverRequest {
  runId: string;
  stepId: string;
  baselineStepId?: string | undefined;
  /** Optional bounded, sanitized page snapshot; omitted for live discovery. */
  snapshot?: unknown;
}

export interface DriftRepairDiscoverResponse {
  discovery: DriftRepairCandidates;
  source: 'live' | 'snapshot';
}

export interface DriftRepairCandidatePreviewRequest {
  runId: string;
  stepId: string;
  baselineStepId?: string | undefined;
  discovery: DriftRepairCandidates;
  candidateId: string;
  confirmAmbiguous?: boolean | undefined;
  reason?: string | undefined;
}

export interface DriftRepairCandidatePreviewResponse {
  proposal: DriftRepairProposal;
}

export interface DriftRepairCandidateApplyRequest {
  runId: string;
  stepId: string;
  baselineStepId?: string | undefined;
  proposal: DriftRepairProposal;
  reviewer?: string | undefined;
  confirmApply?: boolean | undefined;
}

export interface DriftRepairUndoRequest {
  confirmUndo?: boolean | undefined;
  reviewer?: string | undefined;
  reason?: string | undefined;
}

export interface DriftRepairUndoResponse {
  outputId: string;
  projectName: string;
  project: JourneyProject;
  historyRecord: DriftRepairHistoryRecord;
  undoneRecord: DriftRepairHistoryRecord;
  repairCount: number;
}

export interface DriftRepairListResponse {
  repairs: DriftRepairHistoryEntry[];
}

export interface DriftAcceptRequest {
  runId: string;
  reviewer: string;
  note?: string | undefined;
  confirmReplace?: boolean | undefined;
  allowEnvironmentMismatch?: boolean | undefined;
  masks?: DriftMask[] | undefined;
}

export interface DriftAcceptResponse {
  summary: DriftBaselineSummary;
  review: BaselineReviewRecord;
  classification: DriftComparison['classification'];
  code: DriftComparison['code'];
  mismatches: DriftComparison['environment']['mismatches'];
}

export interface DriftRollbackRequest {
  reviewer?: string | undefined;
  note?: string | undefined;
  confirmRollback?: boolean | undefined;
}

export interface DriftRollbackResponse {
  summary: DriftBaselineSummary;
  review: BaselineReviewRecord;
}

export interface DriftRegenerateRequest {
  sourceRunId: string;
  projectId?: string | undefined;
  project?: JourneyProject | undefined;
  stepIds?: string[] | undefined;
  sessionState?: boolean | undefined;
  appRevision?: string | undefined;
  confirmRegenerate?: boolean | undefined;
}

export interface DriftRegenerateResponse {
  jobId: string;
}

export interface DriftRegenerationSummary {
  runId: string;
  baselineId: string;
  sourceRunId: string | null;
  createdAt: string;
  projectName: string | null;
  mode: RegenerationRecord['mode'];
  reusedSceneIds: string[];
  recapturedSceneIds: string[];
  reasons: string[];
  timings: RegenerationTimings;
  fallbackReason: string | null;
  videoUrl: string | null;
  durationMs: number | null;
  frames: number;
  status: string | null;
  repaired: boolean;
}

export interface DriftRegenerationResponse {
  regeneration: DriftRegenerationSummary;
  plan: RegenerationPlan;
  record: RegenerationRecord;
}

export interface DriftRegenerationListResponse {
  regenerations: DriftRegenerationSummary[];
}
