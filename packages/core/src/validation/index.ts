/**
 * Plan validation - the shared semantic boundary for every planning mode.
 *
 * The protocol schema proves a plan is structurally well formed. This module
 * proves the things a schema cannot: that the plan can actually start, stays
 * inside the approved origins, does not target consequential controls, uses
 * role names a browser locator understands, and is bounded. Automatic,
 * AI-assisted and manual planning all pass through it.
 *
 * It never claims runtime success: whether a target exists or an assertion
 * holds is only knowable in a browser.
 */

import type { JourneyProject, JourneyStep } from '@journey/protocol';
import { assertSupportedStage } from '../capture/layout.js';
import { isPotentiallyDestructive, isSensitiveField } from '../safety/index.js';

export type ValidationSeverity = 'error' | 'warning';

export type ValidationCode =
  | 'empty-plan'
  | 'missing-initial-navigation'
  | 'unapproved-origin'
  | 'duplicate-step-id'
  | 'unknown-role'
  | 'consequential-action'
  | 'sensitive-input'
  | 'unsupported-action-target'
  | 'too-many-steps'
  | 'too-long'
  | 'redundant-action'
  | 'weak-assertion'
  | 'keyframe-out-of-span'
  | 'keyframe-ineffective'
  | 'unsupported-presentation';

export interface PlanValidationIssue {
  code: ValidationCode;
  severity: ValidationSeverity;
  message: string;
  stepId?: string;
  index?: number;
}

export interface PlanValidationOptions {
  /** Project target; its origin is approved by default. */
  targetUrl?: string | undefined;
  /** Explicit approved origins, replacing the target origin. */
  approvedOrigins?: ReadonlySet<string> | undefined;
  /** Permit clicks the safety policy would block. */
  allowConsequentialActions?: boolean | undefined;
  /** Hard wall-clock bound for one recording. */
  maxDurationMs?: number | undefined;
  /** Reject plans above this step count (protocol allows 500). */
  maxSteps?: number | undefined;
  /** An executable plan must start by navigating to the application. */
  requireInitialNavigation?: boolean | undefined;
}

export class PlanValidationError extends Error {
  override name = 'PlanValidationError';
  readonly issues: PlanValidationIssue[];

  constructor(issues: PlanValidationIssue[]) {
    super(formatIssues(issues));
    this.issues = issues;
  }
}

export function validateSteps(
  steps: JourneyStep[],
  options: PlanValidationOptions = {},
): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = [];
  const approved = options.approvedOrigins ?? originSet(options.targetUrl);
  const maxDurationMs = options.maxDurationMs ?? 180_000;

  if (steps.length === 0) {
    issues.push({
      code: 'empty-plan',
      severity: 'error',
      message: 'The plan is empty: add at least one action.',
    });
    return issues;
  }

  if (options.requireInitialNavigation ?? true) {
    // A leading wait is harmless, but no interaction can run before the
    // browser has navigated to the application.
    const firstInteraction = steps.findIndex(
      (step) => step.action !== 'wait' && step.action !== 'navigate',
    );
    const firstNavigate = steps.findIndex((step) => step.action === 'navigate');
    if (firstInteraction !== -1 && (firstNavigate === -1 || firstNavigate > firstInteraction)) {
      const offender = steps[firstInteraction];
      issues.push({
        code: 'missing-initial-navigation',
        severity: 'error',
        message: `The plan must navigate to the application before its first ${offender?.action ?? 'interaction'} step.`,
        ...(offender ? { stepId: offender.id, index: firstInteraction } : {}),
      });
    }
  }

  if (options.maxSteps !== undefined && steps.length > options.maxSteps) {
    issues.push({
      code: 'too-many-steps',
      severity: 'error',
      message: `The plan has ${steps.length} steps; the limit is ${options.maxSteps}.`,
    });
  }

  const seenIds = new Set<string>();
  let declaredWaitMs = 0;
  let previousKey: string | null = null;

  steps.forEach((step, index) => {
    const id = step.id;
    if (seenIds.has(id)) {
      issues.push({
        code: 'duplicate-step-id',
        severity: 'error',
        message: `Step id "${id}" is used more than once.`,
        stepId: id,
        index,
      });
    }
    seenIds.add(id);

    if (step.action === 'navigate' && approved.size > 0) {
      let origin: string | null = null;
      try {
        origin = new URL(step.url).origin;
      } catch {
        // The protocol schema already rejects malformed URLs.
      }
      if (origin === null || !approved.has(origin)) {
        issues.push({
          code: 'unapproved-origin',
          severity: 'error',
          message: `Navigation to "${step.url}" is outside the approved origins (${[...approved].join(', ')}).`,
          stepId: id,
          index,
        });
      }
    }

    if (step.action === 'wait') declaredWaitMs += step.durationMs;

    // Keyframes are a per-step refinement of the interaction's motion. The
    // schema already proves the bounds and the ordering; here we check that
    // they can actually apply: inside the step's declared span, and on an
    // action that produces a pointer event.
    const keyframes = step.motion?.keyframes;
    if (keyframes && keyframes.length > 0) {
      const span = step.motion?.durationMs;
      if (span !== undefined && keyframes.some((keyframe) => keyframe.atMs > span)) {
        issues.push({
          code: 'keyframe-out-of-span',
          severity: 'error',
          message: `Step "${id}" has a keyframe after its ${span} ms duration; shorten the keyframe time or raise durationMs.`,
          stepId: id,
          index,
        });
      }
      if (!['click', 'hover', 'type', 'select', 'focus'].includes(step.action)) {
        issues.push({
          code: 'keyframe-ineffective',
          severity: 'warning',
          message: `Step "${id}" is a ${step.action} action: keyframes only affect pointer interactions and will be ignored.`,
          stepId: id,
          index,
        });
      }
    }

    if ('target' in step) {
      const target = step.target;
      const targetName =
        target.strategy === 'role' || target.strategy === 'label' || target.strategy === 'heading'
          ? target.name
          : target.strategy === 'text'
            ? target.text
            : target.strategy === 'testId'
              ? target.value
              : target.selector;

      const consequential =
        (step.action === 'click' || step.action === 'select' || step.action === 'type') &&
        !options.allowConsequentialActions &&
        isPotentiallyDestructive(
          `${targetName}${step.action === 'select' ? ` ${step.value}` : ''}`,
        );
      if (consequential) {
        issues.push({
          code: 'consequential-action',
          severity: 'error',
          message: `Refusing consequential action on "${targetName}": it looks destructive or purchasing. Re-run with --allow-consequential-actions to permit it.`,
          stepId: id,
          index,
        });
      }

      if (
        (step.action === 'type' || step.action === 'select') &&
        target.strategy === 'role' &&
        ['button', 'link', 'tab', 'heading', 'checkbox', 'radio', 'switch'].includes(target.role)
      ) {
        issues.push({
          code: 'unsupported-action-target',
          severity: 'error',
          message: `A ${target.role} cannot receive a ${step.action} action (step "${id}").`,
          stepId: id,
          index,
        });
      }

      if (step.action === 'type' && isSensitiveField(targetName)) {
        issues.push({
          code: 'sensitive-input',
          severity: 'error',
          message: `Refusing to type into the sensitive field "${targetName}".`,
          stepId: id,
          index,
        });
      }

      if (step.action === 'assert' && step.state === undefined && step.text === undefined) {
        issues.push({
          code: 'weak-assertion',
          severity: 'warning',
          message: `Assertion "${id}" only checks visibility; add a state or text expectation.`,
          stepId: id,
          index,
        });
      }

      const key = `${step.action}:${JSON.stringify(target)}`;
      if (key === previousKey && ['scroll', 'focus', 'hover'].includes(step.action)) {
        issues.push({
          code: 'redundant-action',
          severity: 'warning',
          message: `Step "${id}" repeats the previous ${step.action} on the same target.`,
          stepId: id,
          index,
        });
      }
      previousKey = key;
    } else {
      previousKey = null;
    }
  });

  if (declaredWaitMs > maxDurationMs) {
    issues.push({
      code: 'too-long',
      severity: 'error',
      message: `Declared waits total ${declaredWaitMs} ms; the recording bound is ${maxDurationMs} ms.`,
    });
  } else if (declaredWaitMs > 60_000) {
    issues.push({
      code: 'too-long',
      severity: 'warning',
      message: `Declared waits total ${declaredWaitMs} ms; this is a long demonstration.`,
    });
  }

  return issues;
}

/** Throw a readable PlanValidationError when the plan has blocking issues. */
export function assertValidPlan(steps: JourneyStep[], options: PlanValidationOptions = {}): void {
  const errors = validateSteps(steps, options).filter((issue) => issue.severity === 'error');
  if (errors.length > 0) throw new PlanValidationError(errors);
}

/** Validate an already schema-parsed project. */
export function validateProject(
  project: JourneyProject,
  options: Omit<PlanValidationOptions, 'targetUrl'> = {},
): PlanValidationIssue[] {
  const issues = validateSteps(project.steps, { ...options, targetUrl: project.target.url });
  // The protocol accepts a wider range than the renderer can encode; say so
  // here instead of failing later in the middle of a recording.
  try {
    assertSupportedStage(project.presentation);
  } catch (error) {
    issues.unshift({
      code: 'unsupported-presentation',
      severity: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return issues;
}

export function assertValidProject(
  project: JourneyProject,
  options: Omit<PlanValidationOptions, 'targetUrl'> = {},
): void {
  const errors = validateProject(project, options).filter((issue) => issue.severity === 'error');
  if (errors.length > 0) throw new PlanValidationError(errors);
}

function originSet(targetUrl: string | undefined): ReadonlySet<string> {
  if (!targetUrl) return new Set();
  try {
    return new Set([new URL(targetUrl).origin]);
  } catch {
    return new Set();
  }
}

function formatIssues(issues: PlanValidationIssue[]): string {
  const lines = issues.map(
    (issue) => `  - ${issue.stepId ? `[${issue.stepId}] ` : ''}${issue.message}`,
  );
  return ['The plan is not valid:', ...lines].join('\n');
}
