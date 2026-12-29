/**
 * Public SDK facade (roadmap K5).
 *
 * One stable entry point for programmatic use: validate a project, plan a
 * demonstration, record it and re-export an existing run. The facade accepts
 * plain values, returns plain results and never launches a browser from
 * validation, planning or export. Recording still requires explicit options
 * and runs the same preflight, validation and safety checks as the CLI.
 */

import { projectSchema, type JourneyProject } from '@journey/protocol';
import { plan as planWithDirector, type PlanRequest, type PlanResult } from '../director/index.js';
import {
  exportRun as exportRunWithCore,
  recordProject,
  type ExportOptions,
  type RecordOptions,
  type RecordResult,
} from '../replay/index.js';
import { validateProject } from '../validation/index.js';

export interface SdkIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

export type SdkValidationResult =
  { ok: true; issues: SdkIssue[] } | { ok: false; issues: SdkIssue[] };

export type SdkPlanInput = Omit<PlanRequest, 'mode'> & { mode?: PlanRequest['mode'] };

export type JourneySdkErrorCode = 'invalid-project' | 'aborted';

/** Typed error thrown by the SDK facade for invalid input and cancellation. */
export class JourneySdkError extends Error {
  readonly code: JourneySdkErrorCode;

  constructor(code: JourneySdkErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'JourneySdkError';
    this.code = code;
  }
}

export interface JourneySdkDrivers {
  /** Optional drivers for tests and embedding; normal callers omit them. */
  plan?: (request: PlanRequest) => Promise<PlanResult>;
  record?: (project: JourneyProject, options: RecordOptions) => Promise<RecordResult>;
  exportRun?: (runDir: string, options?: ExportOptions) => Promise<string>;
}

export interface JourneyClient {
  /** Parse a project document and report blocking and non-blocking issues. */
  validateProject(projectInput: unknown): SdkValidationResult;
  /** Plan a demonstration. Defaults to the deterministic automatic planner. */
  plan(input: SdkPlanInput): Promise<PlanResult>;
  /** Record and export a project into a fresh run directory. */
  record(projectInput: unknown, options: RecordOptions): Promise<RecordResult>;
  /** Re-compose an existing run into a video and return the video path. */
  exportRun(runDir: string, options?: ExportOptions): Promise<string>;
}

function schemaIssues(error: unknown): SdkIssue[] {
  if (error instanceof Error && 'issues' in error) {
    const issues = (error as { issues?: Array<{ path?: PropertyKey[]; message?: string }> }).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues.slice(0, 20).map((issue) => ({
        code: 'schema-invalid',
        severity: 'error' as const,
        message: `${issue.path?.map(String).join('.') ?? 'project'}: ${issue.message ?? 'invalid value'}`,
      }));
    }
  }
  return [
    {
      code: 'schema-invalid',
      severity: 'error',
      message: error instanceof Error ? error.message : String(error),
    },
  ];
}

function abortError(cause: unknown): JourneySdkError {
  return new JourneySdkError('aborted', 'Journey SDK operation was aborted.', { cause });
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw abortError(signal.reason);
  }
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted === true) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function mapCancellation(error: unknown, signal: AbortSignal | undefined): unknown {
  if (error instanceof JourneySdkError) return error;
  return isAbort(error, signal) ? abortError(error) : error;
}

/**
 * Create a Journey client. Normal callers omit the drivers argument and get
 * the core implementation.
 */
export function createJourneyClient(drivers: JourneySdkDrivers = {}): JourneyClient {
  const planImpl = drivers.plan ?? planWithDirector;
  const recordImpl = drivers.record ?? recordProject;
  const exportImpl = drivers.exportRun ?? exportRunWithCore;
  return {
    validateProject(projectInput) {
      const parsed = projectSchema.safeParse(projectInput);
      if (!parsed.success) {
        return { ok: false, issues: schemaIssues(parsed.error) };
      }
      const issues = validateProject(parsed.data).map((issue) => ({
        code: issue.code,
        severity: issue.severity,
        message: issue.message,
      }));
      return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
    },
    async plan(input) {
      assertNotAborted(input.signal);
      try {
        return await planImpl({ ...input, mode: input.mode ?? 'automatic' });
      } catch (error) {
        throw mapCancellation(error, input.signal);
      }
    },
    async record(projectInput, options) {
      assertNotAborted(options.signal);
      const parsed = projectSchema.safeParse(projectInput);
      if (!parsed.success) {
        const issues = schemaIssues(parsed.error);
        throw new JourneySdkError(
          'invalid-project',
          `Invalid Journey project: ${issues.map((issue) => issue.message).join('; ')}`,
        );
      }
      try {
        return await recordImpl(parsed.data, options);
      } catch (error) {
        throw mapCancellation(error, options.signal);
      }
    },
    async exportRun(runDir, options) {
      try {
        return await exportImpl(runDir, options);
      } catch (error) {
        throw mapCancellation(error, options?.signal);
      }
    },
  };
}
