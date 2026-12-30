/** API contract shared by the Studio server and the Studio UI. */
import type {
  PlanTimings,
  RecordingOptionsSnapshot,
  RecoveryPlan,
  RunFailure,
} from '@journey/core';
import type { AnyJourneyProject, JourneyProject } from '@journey/protocol';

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

export interface JobResult {
  runId?: string | undefined;
  runDir?: string | undefined;
  videoPath?: string | null | undefined;
  durationMs?: number | undefined;
  frames?: number | undefined;
  /** Encoded output properties, when the job produced a video. */
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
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
}

export interface ExportResponse {
  jobId: string;
}

export interface ApiError {
  error: string;
}
