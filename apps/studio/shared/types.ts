/** API contract shared by the Studio server and the Studio UI. */
import type { AnyJourneyProject, JourneyProject } from '@journey/protocol';

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  /** AI planner configuration, origin only - never the key or full URL. */
  ai?: { configured: boolean; endpoint: string | null; local: boolean } | undefined;
}

export interface SessionResponse {
  token: string;
}

export type JobKind = 'plan' | 'preview' | 'record' | 'export';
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

export type ExportQuality = 'draft' | 'balanced' | 'high';
export type ExportFormat = 'mp4' | 'webm' | 'gif';

/** Composition timings and frame reuse counts reported by the engine. */
export interface ComposeDiagnostics {
  outputFrames: number;
  passes: number;
  framesRendered: number;
  framesReused: number;
  decodeMs: number;
  drawMs: number;
  renderMs: number;
  writeMs: number;
  workers: number;
}

export interface ProbeCheckDiagnostic {
  name: string;
  ok: boolean;
  status?: string | undefined;
  detail?: string | undefined;
  attempts?: number | undefined;
}

/** Compact engine capability diagnostics from run.json or a job result. */
export interface ProbeDiagnostics {
  engine: 'chromium' | 'blood';
  version: string | null;
  source: 'live' | 'cache';
  probeVersion: number;
  probedAt: string;
  supported: boolean;
  outcome?: 'supported' | 'unsupported' | 'inconclusive' | undefined;
  checks: ProbeCheckDiagnostic[];
}

export interface JobResult {
  runId?: string | undefined;
  runDir?: string | undefined;
  videoPath?: string | null | undefined;
  durationMs?: number | undefined;
  frames?: number | undefined;
  /** Encoded output properties, when the job produced a video. */
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
  /** Engine and capability-probe facts for the run this job produced. */
  browserEngine?: string | undefined;
  browserEngineRequested?: string | undefined;
  browserEngineReason?: string | undefined;
  browserEngineProbe?: ProbeDiagnostics | undefined;
  browserEngineProbeError?: string | undefined;
  /** Composition statistics for this export; absent on a cache hit. */
  compose?: ComposeDiagnostics | undefined;
  cacheHit?: boolean | undefined;
  quality?: ExportQuality | undefined;
  format?: ExportFormat | undefined;
  /** Presentation variant applied to an export; absent for default exports. */
  presentationVariant?: string | undefined;
  /** True when the job produced a preview artifact, not a final export. */
  preview?: boolean | undefined;
  /** Run whose stored frames produced the preview. */
  previewOfRunId?: string | undefined;
  /** Authenticated loopback URL for a preview artifact. */
  previewUrl?: string | undefined;
  /** True when a preview left the canonical run manifest untouched. */
  canonicalManifestUnchanged?: boolean | undefined;
  warnings?: string[] | undefined;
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
  /** Browser engine that captured the run; absent on legacy runs. */
  browserEngine?: string | undefined;
  /** Capability-probe summary for the run, when one was recorded. */
  browserEngineProbeSupported?: boolean | undefined;
  browserEngineProbeOutcome?: string | undefined;
}

/** Full run manifest subset the Studio shows in diagnostics. */
export interface RunDetailResponse {
  id: string;
  status: string;
  createdAt: string;
  source?: 'browser' | 'desktop' | undefined;
  video: string | null;
  durationMs: number | null;
  frames: number;
  captureDurationMs?: number | undefined;
  framesBytes?: number | undefined;
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
  browserEngine?: string | undefined;
  browserEngineRequested?: string | undefined;
  browserEngineReason?: string | undefined;
  browserEngineProbe?: ProbeDiagnostics | undefined;
  browserEngineProbeError?: string | undefined;
  failureStage?: 'capture' | 'export' | 'guard' | undefined;
  error?: string | undefined;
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
  /** Browser engine (ADR 0011); Chromium when omitted. */
  engine?: 'chromium' | 'auto' | 'blood' | undefined;
  /** Serialized step targets to leave out of the plan (the application map). */
  exclude?: string[] | undefined;
}

export interface PlanResponse {
  project: JourneyProject;
  planner: string;
  notes: string[];
  /** Engine selected for discovery inside planning; null when not reported. */
  browserEngine?: 'chromium' | 'blood' | null | undefined;
  /** Engine value the caller requested (chromium, blood or auto). */
  browserEngineRequested?: 'chromium' | 'blood' | 'auto' | null | undefined;
  /** Why that engine was selected, including any auto fallback. */
  browserEngineReason?: string | null | undefined;
}

export type StudioProject = AnyJourneyProject;

/** Accepted planning request: follow the job, then read its `plan` result. */
export interface PlanJobResponse {
  jobId: string;
}

export interface DiscoverRequest {
  url: string;
  /** Optional objective; orders discovery toward relevant pages and reports coverage. */
  goal?: string | undefined;
  /** Browser engine (ADR 0011); Chromium when omitted. */
  engine?: 'chromium' | 'auto' | 'blood' | undefined;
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

export interface ExportRequest {
  /** Built-in presentation variant id; explicit fields below override its defaults. */
  variant?: string | undefined;
  theme?: 'light' | 'dark' | undefined;
  pace?: Pace | undefined;
  /** Container for the re-export; MP4 when omitted. */
  format?: ExportFormat | undefined;
  fps?: number | undefined;
  /** Camera motion; omitted keeps the stored project setting. */
  motion?: 'smooth' | 'none' | undefined;
  /** Encoding effort; `draft` is a fast preview from stored frames. */
  quality?: ExportQuality | undefined;
  /** Request a preview artifact without changing the canonical run metadata. */
  preview?: boolean | undefined;
  /** Optional stage override, so aspect-ratio changes preview without a browser. */
  stage?: { width: number; height: number } | undefined;
}

export interface ExportResponse {
  jobId: string;
}

export interface ApiError {
  error: string;
}

export type DiagnosticEvidenceValue =
  | string
  | number
  | boolean
  | null
  | DiagnosticEvidenceValue[]
  | { [key: string]: DiagnosticEvidenceValue };

/** One presentation diagnostic, mirrored from the core analyzer report. */
export interface PresentationDiagnosticView {
  id: string;
  kind: string;
  classification: 'deterministic-defect' | 'heuristic-recommendation';
  severity: 'error' | 'warning' | 'info';
  timestampMs: number | null;
  endTimestampMs?: number | undefined;
  stepId: string | null;
  scene: string | null;
  elementId?: string | undefined;
  message: string;
  evidence: { [key: string]: DiagnosticEvidenceValue };
  correctiveAction: string;
}

export interface NotEvaluatedCheckView {
  check: string;
  reason: string;
}

/** Presentation diagnostics with explicit evidence coverage. */
export interface PresentationDiagnosticsReportView {
  schemaVersion: number;
  evaluationStatus: 'complete' | 'partial';
  project: {
    name: string;
    stepCount: number;
    presentation: { width: number; height: number; fps: number; theme: string; motion: string };
  };
  data: {
    timeline: boolean;
    frames: boolean;
    sourceDimensions: boolean;
    sourceViewport: { width: number; height: number } | null;
    sourceViewportOrigin: string | null;
  };
  evaluatedChecks: string[];
  notEvaluated: NotEvaluatedCheckView[];
  summary: {
    total: number;
    errors: number;
    warnings: number;
    infos: number;
    deterministicDefects: number;
    heuristicRecommendations: number;
  };
  diagnostics: PresentationDiagnosticView[];
}

export interface PresentationVariantControlInfo {
  status: 'supported' | 'partial' | 'unsupported';
  note: string;
}

/** One built-in presentation variant resolved through core. */
export interface PresentationVariantInfo {
  id: string;
  label: string;
  description: string;
  aspectRatio: string;
  exportOptions: {
    format: string;
    quality: string;
    theme: string;
    fps: number;
    stage: { width: number; height: number };
    motion: string;
    pace: string;
  };
  exportDefaults: { format: string; quality: string };
  direction: {
    pace: string;
    framing: string;
    transition: string;
    calloutDensity: string;
    introOutro: string;
  };
  controlSupport: { [control: string]: PresentationVariantControlInfo };
  limitations: Array<PresentationVariantControlInfo & { control: string }>;
  overridesApplied: string[];
}

export interface PresentationVariantsResponse {
  variants: PresentationVariantInfo[];
}

export interface PresentationDiagnosticsResponse {
  runId: string;
  variantId: string | null;
  variant: PresentationVariantInfo | null;
  report: PresentationDiagnosticsReportView;
  /** Notes about malformed or missing evidence; empty when all files loaded. */
  evidenceNotes: string[];
}
