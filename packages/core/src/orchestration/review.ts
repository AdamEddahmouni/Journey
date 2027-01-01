/**
 * Offline review of one `journey.orchestration` document.
 *
 * Review is pure: it reads the document, applies the closed protocol schema,
 * the stateless policy checks and the policy engine's risk classification. It
 * needs no local terminal profile, project mapping, browser or human. It never
 * resolves paths, reads files, starts a process or dispatches an action, so a
 * Studio panel can show what a document declares without becoming an execution
 * entry point. Real runs stay with `journey orchestrate` and the core runner.
 */

import {
  safeParseOrchestration,
  stepSchema,
  terminalActionSchema,
  type OrchestrationDocument,
  type OrchestrationStep,
  type OrchestrationTarget,
  type RiskClass,
} from '@journey/protocol';
import {
  browserStepTargetName,
  classifyBrowserStep,
  classifyRisk,
  terminalAllowlistIssue,
} from '../desktop/policy.js';
import { isPotentiallyDestructive, isSensitiveField } from '../safety/index.js';

/** One target declaration, without local profile or endpoint values. */
export interface OrchestrationReviewTarget {
  id: string;
  family: 'terminal' | 'browser';
  /** Origin approved for navigation on a browser target. */
  origin?: string;
  /** Exact command allowlist entries on a terminal target. */
  allowCommands?: readonly string[];
}

/** One step with its static risk class and notes that need no local state. */
export interface OrchestrationReviewStep {
  id: string;
  type: OrchestrationStep['type'];
  /** Short summary built from document fields only. */
  summary: string;
  /** Static risk class for a live step; absent for playback steps. */
  risk?: RiskClass;
  notes: string[];
}

export interface OrchestrationReview {
  id: string;
  name: string;
  createdAt: string;
  failurePolicy: OrchestrationDocument['failurePolicy'];
  targets: OrchestrationReviewTarget[];
  steps: OrchestrationReviewStep[];
}

export interface OrchestrationReviewIssue {
  path: string;
  message: string;
}

export type OrchestrationReviewResult =
  { ok: true; review: OrchestrationReview } | { ok: false; issues: OrchestrationReviewIssue[] };

const CONSEQUENTIAL_NOTE =
  'Consequential actions need confirmation when attended and are denied unattended.';

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function reviewTarget(target: OrchestrationTarget): OrchestrationReviewTarget {
  if (target.family === 'browser') {
    const origin = originOf(target.url);
    return { id: target.id, family: 'browser', ...(origin === undefined ? {} : { origin }) };
  }
  return { id: target.id, family: 'terminal', allowCommands: [...target.allowCommands] };
}

function reviewTerminalStep(
  step: Extract<OrchestrationStep, { type: 'terminal' }>,
): OrchestrationReviewStep {
  const parsed = terminalActionSchema.safeParse({
    ...step.action,
    kind: 'terminal',
    id: step.id,
  });
  if (!parsed.success) {
    return {
      id: step.id,
      type: 'terminal',
      summary: `Run a terminal step on target "${step.target}".`,
      notes: ['The terminal action is invalid.'],
    };
  }
  const action = parsed.data;
  const { risk } = classifyRisk(action, { app: 'terminal' });
  const notes: string[] = [];
  let asksConfirmation = true;
  if (action.operation === 'command') {
    notes.push('The command is in the target allowlist.');
    notes.push(
      'Attended runs allow it; an unattended run needs a local profile that allows unattended commands.',
    );
    asksConfirmation = false;
  } else if (action.operation === 'waitFor') {
    notes.push('Waits for literal text in the redacted terminal stream.');
  } else if (action.operation === 'type' || action.operation === 'key') {
    notes.push('Interactive input is never allowlist-authorized.');
  }
  if (risk === 'consequential' && asksConfirmation) notes.push(CONSEQUENTIAL_NOTE);
  return {
    id: step.id,
    type: 'terminal',
    summary: `Run the ${action.operation} action on terminal target "${step.target}".`,
    risk,
    notes,
  };
}

function reviewBrowserStep(
  step: Extract<OrchestrationStep, { type: 'browser' }>,
  target: Extract<OrchestrationTarget, { family: 'browser' }>,
): OrchestrationReviewStep {
  const parsed = stepSchema.safeParse({ ...step.action, id: step.id });
  if (!parsed.success) {
    return {
      id: step.id,
      type: 'browser',
      summary: `Run a browser step on target "${step.target}".`,
      notes: ['The browser action is invalid.'],
    };
  }
  const action = parsed.data;
  const { risk } = classifyBrowserStep(action);
  const notes: string[] = [];
  if (action.action === 'navigate') {
    const origin = originOf(action.url);
    const targetOrigin = originOf(target.url);
    notes.push(
      origin !== undefined && targetOrigin !== undefined && origin === targetOrigin
        ? 'Navigation stays within the target origin.'
        : 'Navigation leaves the target origin and is refused.',
    );
  }
  const sensitive =
    action.action === 'type' && isSensitiveField(browserStepTargetName(action) ?? '');
  if (sensitive) {
    notes.push('Typing into a sensitive field is refused by policy.');
  }
  if (
    !sensitive &&
    (action.action === 'click' || action.action === 'type' || action.action === 'select') &&
    isPotentiallyDestructive(
      action.action === 'select'
        ? `${browserStepTargetName(action) ?? ''} ${action.value}`
        : (browserStepTargetName(action) ?? ''),
    )
  ) {
    notes.push('The target label looks consequential.');
  }
  if (risk === 'consequential' && !sensitive) notes.push(CONSEQUENTIAL_NOTE);
  return {
    id: step.id,
    type: 'browser',
    summary: `Run the ${action.action} action on browser target "${step.target}".`,
    risk,
    notes,
  };
}

function reviewStep(
  step: OrchestrationStep,
  targets: ReadonlyMap<string, OrchestrationTarget>,
): OrchestrationReviewStep {
  if (step.type === 'playback') {
    return {
      id: step.id,
      type: 'playback',
      summary: `Play stored project "${step.project.id}" (schemaVersion ${step.project.schemaVersion}) without calling an adapter.`,
      notes: ['The project is resolved from a local mapping at run time.'],
    };
  }
  const target = targets.get(step.target);
  if (target === undefined) {
    return {
      id: step.id,
      type: step.type,
      summary: `Run a ${step.type} step on target "${step.target}".`,
      notes: ['The target is not declared.'],
    };
  }
  if (step.type === 'terminal' && target.family === 'terminal') {
    return reviewTerminalStep(step);
  }
  if (step.type === 'browser' && target.family === 'browser') {
    return reviewBrowserStep(step, target);
  }
  return {
    id: step.id,
    type: step.type,
    summary: `Run a ${step.type} step on target "${step.target}".`,
    notes: ['The step and target families do not match.'],
  };
}

/**
 * Validate and review one untrusted orchestration document. Invalid input
 * returns bounded path and message issues instead of throwing; a valid
 * document returns its targets and per-step risk classes and static notes.
 */
export function reviewOrchestration(input: unknown): OrchestrationReviewResult {
  const parsed = safeParseOrchestration(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.') || '(root)',
        message: issue.message,
      })),
    };
  }
  const document = parsed.data;
  const issues: OrchestrationReviewIssue[] = [];
  document.targets.forEach((target, index) => {
    if (target.family !== 'terminal') return;
    const issue = terminalAllowlistIssue(target.allowCommands);
    if (issue !== undefined) {
      issues.push({ path: `targets.${index}.allowCommands`, message: issue });
    }
  });
  if (issues.length > 0) return { ok: false, issues };

  const targetsById = new Map<string, OrchestrationTarget>(
    document.targets.map((target) => [target.id, target]),
  );
  return {
    ok: true,
    review: {
      id: document.id,
      name: document.name,
      createdAt: document.createdAt,
      failurePolicy: document.failurePolicy,
      targets: document.targets.map(reviewTarget),
      steps: document.steps.map((step) => reviewStep(step, targetsById)),
    },
  };
}
