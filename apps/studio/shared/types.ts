/** API contract shared by the Studio server and the Studio UI. */
import type { JourneyProject } from '@journey/protocol';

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
}

export interface StoredProjectSummary {
  id: string;
  name: string;
  savedAt: string;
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
}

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
