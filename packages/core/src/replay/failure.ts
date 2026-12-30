/**
 * Structured run failures and the recovery choices they allow.
 *
 * A run manifest keeps the historical `status`, `failureStage` and `error`
 * fields and adds a bounded, machine-readable `failure` object. The object
 * never contains page HTML, session state or raw browser payloads: only a
 * classified code, a bounded message, the failed step and - for an ambiguous
 * target - the short candidate descriptions the Actor already reports.
 */
import { describeTarget, type JourneyStep } from '@journey/protocol';
import { z } from 'zod';
import { ActorAbortError, AmbiguousTargetError, HiddenControlError } from '../actor/index.js';
import { SafetyError, SideEffectBlockedError } from '../safety/index.js';

/** Machine-readable failure classes. New classes are additive. */
export const RUN_FAILURE_CODES = [
  'AMBIGUOUS_TARGET',
  'HIDDEN_CONTROL',
  'TARGET_NOT_FOUND',
  'ASSERTION_FAILED',
  'SAFETY_BLOCKED',
  'NO_SIDE_EFFECTS_BLOCKED',
  'DURATION_EXCEEDED',
  'CANCELLED',
  'CAPTURE_FAILED',
  'EXPORT_FAILED',
  'SETUP_FAILED',
  'UNKNOWN',
] as const;
export type RunFailureCode = (typeof RUN_FAILURE_CODES)[number];

/** Stage of the run that produced the failure. `setup` covers pre-capture setup. */
export const RUN_FAILURE_STAGES = ['setup', 'capture', 'guard', 'export'] as const;
export type RunFailureStage = (typeof RUN_FAILURE_STAGES)[number];

/** Hard bounds keep a manifest bounded even when the page text is hostile. */
export const MAX_FAILURE_MESSAGE = 600;
export const MAX_FAILURE_DETAIL = 300;
export const MAX_FAILURE_CANDIDATES = 5;

export const runFailureStepSchema = z.object({
  /** Zero-based index of the failed step in the project. */
  index: z.number().int().nonnegative(),
  id: z.string().max(200),
  action: z.string().max(40),
  /** Bounded target description, never page content. */
  target: z.string().max(MAX_FAILURE_DETAIL).optional(),
});
export type RunFailureStep = z.infer<typeof runFailureStepSchema>;

export const runFailureSchema = z.object({
  code: z.enum(RUN_FAILURE_CODES),
  stage: z.enum(RUN_FAILURE_STAGES),
  message: z.string().max(MAX_FAILURE_MESSAGE),
  /**
   * True only when repeating the run cannot repeat an action whose outcome is
   * unknown and cannot re-execute an ambiguous target. A caller must still
   * treat a retry as an explicit user action.
   */
  retryable: z.boolean(),
  /** True when the failed step may already have dispatched input to the page. */
  dispatchUncertain: z.boolean(),
  /** True when the target matched several controls and needed a human choice. */
  ambiguous: z.boolean(),
  /**
   * True when a completed earlier step may have changed application state
   * (click, type, select, or a later navigation). A fresh replay from step 1
   * repeats those steps, so it needs an explicit user confirmation. Older
   * manifests omit this field; recovery treats a missing value as uncertain.
   */
  priorInteractions: z.boolean().optional(),
  /** The step that was executing when the failure happened, when known. */
  step: runFailureStepSchema.optional(),
  /** Short candidate descriptions for an ambiguous target; never HTML. */
  candidates: z.array(z.string().max(MAX_FAILURE_DETAIL)).max(MAX_FAILURE_CANDIDATES).optional(),
});
export type RunFailure = z.infer<typeof runFailureSchema>;

export interface RunFailureContext {
  stage: RunFailureStage;
  /** The step the Actor was executing, with its zero-based index. */
  step?: { index: number; step: JourneyStep } | null | undefined;
  /** True when input may already have reached the page for that step. */
  dispatchUncertain?: boolean | undefined;
  /** True when the run was cancelled by the user or the caller's signal. */
  cancelled?: boolean | undefined;
  /** True when a completed earlier step may have changed application state. */
  priorInteractions?: boolean | undefined;
}

/**
 * Base retry safety by code. Repeating a target that matched several controls,
 * a refused control, a policy block or a duration limit cannot repair it, so
 * those are never retryable.
 */
const RETRYABLE: Record<RunFailureCode, boolean> = {
  AMBIGUOUS_TARGET: false,
  HIDDEN_CONTROL: false,
  TARGET_NOT_FOUND: true,
  ASSERTION_FAILED: true,
  SAFETY_BLOCKED: false,
  NO_SIDE_EFFECTS_BLOCKED: false,
  DURATION_EXCEEDED: false,
  CANCELLED: true,
  CAPTURE_FAILED: true,
  EXPORT_FAILED: true,
  SETUP_FAILED: true,
  UNKNOWN: true,
};

/** Placeholder used when a diagnostic value is removed. */
const REDACTED = 'redacted';

/**
 * Remove secrets and private values from failure diagnostics before they are
 * stored in a manifest or shown in Studio. This is for shareable diagnostic
 * text, not for the local project file: URLs keep origin and path but lose
 * credentials, query values and fragments; emails, tokens, long numbers,
 * local absolute paths and embedded markup are replaced.
 */
export function redactDiagnosticText(value: string): string {
  let out = value.replace(/<[^<>]{1,500}>/g, ' ');
  // Embedded data URLs can carry screenshots, tokens or private payloads.
  out = out.replace(/\bdata:[^\s<>"')]+/gi, '[data-url]');
  out = out.replace(/\bhttps?:\/\/[^\s<>"')\]]+/gi, (raw) => {
    let candidate = raw;
    let trailing = '';
    const punctuation = /[.,;:!?]+$/.exec(candidate);
    if (punctuation) {
      trailing = punctuation[0];
      candidate = candidate.slice(0, -trailing.length);
    }
    try {
      const url = new URL(candidate);
      url.username = '';
      url.password = '';
      const keys = [...new Set(url.searchParams.keys())];
      url.search =
        keys.length > 0
          ? `?${keys.map((key) => `${encodeURIComponent(key)}=${REDACTED}`).join('&')}`
          : '';
      url.hash = '';
      return `${url.toString()}${trailing}`;
    } catch {
      return `${REDACTED}-url${trailing}`;
    }
  });
  out = out.replace(/\bfile:\/\/[^\s<>"')]+/gi, '[local-path]');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [redacted]');
  out = out.replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, 'Basic [redacted]');
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    '[redacted]',
  );
  out = out.replace(
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AKIA|AIza|hf_|xai-|gsk_|pplx-|npm_|nvapi-|csk-|sbp_)[A-Za-z0-9_=-]{6,}\b/g,
    '[redacted]',
  );
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]');
  // Quoted absolute paths can contain spaces and must be removed as a whole.
  out = out.replace(
    /(["'])(?:[A-Za-z]:\\|\\\\|\/)[^"']*\1/g,
    (_match, quote: string) => `${quote}[local-path]${quote}`,
  );
  // Unquoted Windows paths, including paths with spaces, stop at a delimiter.
  out = out.replace(
    /(^|[\s"'(=:,])(?:[A-Za-z]:\\|\\\\)[^\n"'<>|,;)]*/g,
    (_match, prefix: string) => `${prefix}[local-path]`,
  );
  // Common POSIX private roots may contain spaces; redact through the delimiter.
  out = out.replace(
    /(^|[\s"'(=:,])\/(?:home|Users|tmp|var|etc|opt|root|workspace|mnt|private|Volumes)\/[^\n"'<>|,;)]*/g,
    (_match, prefix: string) => `${prefix}[local-path]`,
  );
  out = out.replace(
    /(^|[\s"'(=:,])\/(?:home|Users|tmp|etc|opt|root|workspace|mnt)(?=$|[\s"'<>),;:])/g,
    (_match, prefix: string) => `${prefix}[local-path]`,
  );
  out = out.replace(
    /(^|[\s"'(=:,])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g,
    (_match, prefix: string) => `${prefix}[local-path]`,
  );
  // Sensitive key/value pairs outside URLs (logs, headers, form summaries).
  out = out.replace(
    /(\b(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|api[_-]?key|apikey|authorization|cookie|session(?:[_-]?id)?|account(?:[_-]?id)?|email)\b\s*[=:]\s*)(["']?)[^\s&"',;]+\2/gi,
    (_match, prefix: string, quote: string) => `${prefix}${quote}${REDACTED}${quote}`,
  );
  out = out.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '[redacted-id]',
  );
  out = out.replace(/\b\d{6,}\b/g, '[redacted-number]');
  return out;
}

/** Strip control characters, collapse whitespace and bound the length. */
function cleanText(value: string, limit: number): string {
  // Unicode category Cc is exactly the control characters (including DEL).
  const normalized = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
}

function sanitizeCandidates(candidates: readonly string[]): string[] {
  return candidates
    .slice(0, MAX_FAILURE_CANDIDATES)
    .map((candidate) => cleanText(redactDiagnosticText(candidate), MAX_FAILURE_DETAIL))
    .filter((candidate) => candidate.length > 0);
}

/** A bounded, human-readable description of what a step targets. */
function describeStep(step: JourneyStep): string | undefined {
  if ('target' in step && step.target !== undefined) return describeTarget(step.target);
  if (step.action === 'navigate') return step.url;
  return undefined;
}

function describeFailureStep(
  step: { index: number; step: JourneyStep } | null | undefined,
): RunFailureStep | undefined {
  if (!step || !Number.isInteger(step.index) || step.index < 0) return undefined;
  const target = describeStep(step.step);
  const id = cleanText(step.step.id, 200);
  return {
    index: step.index,
    id: id.length > 0 ? id : `step-${step.index + 1}`,
    action: step.step.action.slice(0, 40),
    ...(target !== undefined && target.length > 0
      ? { target: cleanText(redactDiagnosticText(target), MAX_FAILURE_DETAIL) }
      : {}),
  };
}

/**
 * Map any thrown value from a run to a bounded structured failure. The mapping
 * is conservative: a step whose input may already have reached the page is
 * marked `dispatchUncertain` and is not retryable.
 */
export function describeRunFailure(error: unknown, context: RunFailureContext): RunFailure {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : '';
  let stage: RunFailureStage = context.stage;
  let code: RunFailureCode;
  let ambiguous = false;
  let candidates: string[] | undefined;

  if (error instanceof AmbiguousTargetError) {
    code = 'AMBIGUOUS_TARGET';
    ambiguous = true;
    candidates = sanitizeCandidates(error.candidates);
  } else if (error instanceof HiddenControlError) {
    code = 'HIDDEN_CONTROL';
  } else if (error instanceof SideEffectBlockedError) {
    code = 'NO_SIDE_EFFECTS_BLOCKED';
    stage = 'guard';
  } else if (error instanceof SafetyError) {
    code = 'SAFETY_BLOCKED';
  } else if (error instanceof ActorAbortError || context.cancelled === true) {
    code = 'CANCELLED';
  } else if (/^Assertion failed:/i.test(message)) {
    code = 'ASSERTION_FAILED';
  } else if (/^Maximum recording duration/i.test(message)) {
    code = 'DURATION_EXCEEDED';
  } else if (name === 'TimeoutError' || /could not resolve/i.test(message)) {
    code =
      stage === 'capture'
        ? 'TARGET_NOT_FOUND'
        : stage === 'export'
          ? 'EXPORT_FAILED'
          : 'CAPTURE_FAILED';
  } else if (stage === 'export') {
    code = /No browser frames were captured/i.test(message) ? 'CAPTURE_FAILED' : 'EXPORT_FAILED';
  } else if (stage === 'guard') {
    code = 'NO_SIDE_EFFECTS_BLOCKED';
  } else if (stage === 'setup') {
    code = 'SETUP_FAILED';
  } else {
    code = 'CAPTURE_FAILED';
  }

  // Only a capture or guard failure can have dispatched input; setup and
  // export failures never touch the page. Earlier completed interactions are
  // also tracked: repeating them from step 1 can repeat an application change.
  const dispatchUncertain =
    (stage === 'capture' || stage === 'guard') && context.dispatchUncertain === true;
  const priorInteractions = context.priorInteractions === true;
  const repeatRisk = priorInteractions && (stage === 'capture' || stage === 'guard');
  const retryable = RETRYABLE[code] && !dispatchUncertain && !repeatRisk;
  const step = describeFailureStep(context.step);

  return {
    code,
    stage,
    message: cleanText(
      redactDiagnosticText(message.length > 0 ? message : code),
      MAX_FAILURE_MESSAGE,
    ),
    retryable,
    dispatchUncertain,
    ambiguous,
    priorInteractions,
    ...(step === undefined ? {} : { step }),
    ...(candidates === undefined || candidates.length === 0 ? {} : { candidates }),
  };
}

export type RecoveryAction =
  | 'retry'
  | 'fresh-replay'
  | 're-export'
  | 'select-target'
  | 'edit-step'
  | 'replan'
  | 'open-project';

export interface RecoveryOption {
  action: RecoveryAction;
  label: string;
  reason: string;
  /** True when the action needs an explicit choice from the user first. */
  requiresUserChoice: boolean;
  /** Candidates to surface for `select-target`. */
  candidates?: string[] | undefined;
}

export interface RecoveryBlock {
  action: RecoveryAction;
  reason: string;
}

export interface RecoveryPlan {
  failure: RunFailure;
  /** Safe actions the user may start explicitly. */
  options: RecoveryOption[];
  /** Actions that must not run, with the reason shown to the user. */
  blocked: RecoveryBlock[];
}

/**
 * Derive the recovery choices for a structured failure.
 *
 * Safety invariants:
 * - an ambiguous target is never executed automatically: `select-target`
 *   requires an explicit user choice, and retry/fresh replay are blocked;
 * - an uncertain dispatch is never repeated: when `dispatchUncertain` is true,
 *   retry/fresh replay are blocked and only editing or re-planning is offered;
 * - a genuinely safe `retry` is offered only when no earlier completed step
 *   could have changed application state (`priorInteractions === false`);
 * - when earlier interactions exist, or an older failure record does not say,
 *   only an explicit `fresh-replay` is offered (user confirmation required).
 *   Checkpoint continuation is not supported; recovery never resumes mid-run.
 */
export function planRunRecovery(failure: RunFailure): RecoveryPlan {
  const options: RecoveryOption[] = [];
  const blocked: RecoveryBlock[] = [];
  const exportStage = failure.stage === 'export';

  if (exportStage) {
    if (failure.code === 'CAPTURE_FAILED') {
      blocked.push({
        action: 'retry',
        reason: 'No frames were captured; edit the project and record again.',
      });
    } else {
      options.push({
        action: 're-export',
        label: 'Re-export video',
        reason: 'The browser recording is complete; rebuild the video from the stored frames.',
        requiresUserChoice: false,
      });
      blocked.push({
        action: 'retry',
        reason: 'The recording is complete; re-export the video instead of recording again.',
      });
    }
  } else if (failure.dispatchUncertain) {
    blocked.push({
      action: 'retry',
      reason:
        'The failed action may already have reached the page. Check the application state and edit the step before running again.',
    });
  } else if (failure.ambiguous) {
    blocked.push({
      action: 'retry',
      reason:
        'The target matches several controls. Pick the intended control or make the target unique first.',
    });
  } else if (failure.code === 'HIDDEN_CONTROL') {
    blocked.push({
      action: 'retry',
      reason: 'The control is hidden or disabled; fix the step first.',
    });
  } else if (failure.code === 'SAFETY_BLOCKED') {
    blocked.push({
      action: 'retry',
      reason: 'The safety policy blocked this action; change the project or policy first.',
    });
  } else if (failure.code === 'NO_SIDE_EFFECTS_BLOCKED') {
    blocked.push({
      action: 'retry',
      reason: 'The no-side-effects guard blocked a request; change the step or allowlist first.',
    });
  } else if (failure.code === 'DURATION_EXCEEDED') {
    blocked.push({
      action: 'retry',
      reason: 'The run reached its time limit; shorten the project before running again.',
    });
  } else if (
    (failure.stage === 'capture' || failure.stage === 'guard') &&
    failure.priorInteractions !== false
  ) {
    // Earlier steps already interacted with the application, or an older
    // record does not prove that they did not. A plain retry is not safe.
    blocked.push({
      action: 'retry',
      reason:
        'Earlier completed steps may have changed the application, so a plain retry is not safe. Start a fresh replay only if you confirm that repeating those steps is safe.',
    });
    options.push({
      action: 'fresh-replay',
      label: 'Start fresh replay from step 1',
      reason:
        'Earlier completed steps interacted with the application. This starts a new recording from step 1 and will run those steps again; confirm that repeating them is safe for the application.',
      requiresUserChoice: true,
    });
  } else if (failure.retryable) {
    options.push({
      action: 'retry',
      label: 'Retry from step 1',
      reason:
        'No earlier interaction ran. Starts a new recording of the same project from step 1 in a new run directory; the failed run stays saved.',
      requiresUserChoice: false,
    });
  } else {
    blocked.push({
      action: 'retry',
      reason: 'This failure needs a project change before another run.',
    });
  }

  if (failure.ambiguous && failure.candidates !== undefined && failure.candidates.length > 0) {
    options.push({
      action: 'select-target',
      label: 'Choose the intended control',
      reason:
        'Several controls match. Pick the target that should run; the run will not continue while the target is ambiguous.',
      requiresUserChoice: true,
      candidates: [...failure.candidates],
    });
  }

  if (!exportStage) {
    if (failure.step !== undefined) {
      options.push({
        action: 'edit-step',
        label: `Edit step ${failure.step.id}`,
        reason: 'Opens the stored project and selects the failed step so you can fix it.',
        requiresUserChoice: false,
      });
    }
    options.push({
      action: 'replan',
      label: 'Re-plan from the URL',
      reason: 'Starts a new plan for the project URL; the stored project stays available.',
      requiresUserChoice: false,
    });
  }

  options.push({
    action: 'open-project',
    label: 'Open project',
    reason: 'Loads the stored project into the editor without running it.',
    requiresUserChoice: false,
  });

  return { failure, options, blocked };
}
