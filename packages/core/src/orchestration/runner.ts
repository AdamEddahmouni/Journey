import {
  safeParseOrchestration,
  terminalActionSchema,
  type OrchestrationProjectReference,
  type OrchestrationStep,
  type OrchestrationTerminalTarget,
  type TerminalAction,
} from '@journey/protocol';
import {
  decidePolicy,
  terminalAllowlistIssue,
  type PolicyContext,
  type PolicyResult,
} from '../desktop/policy.js';
import type { TargetResult } from '../target/index.js';
import type { TerminalAdapter, TerminalProfile } from '../terminal/adapter.js';

export type OrchestrationStepStatus = 'executed' | 'failed' | 'refused' | 'skipped' | 'cancelled';
export type OrchestrationOutcome = 'completed' | 'stopped' | 'failed';

/** What happened to one orchestration step, in document order. */
export interface OrchestrationStepResult {
  id: string;
  type: OrchestrationStep['type'];
  status: OrchestrationStepStatus;
  detail?: string;
  /** Risk and policy decision for a terminal step that reached policy. */
  policy?: PolicyResult;
}

export interface OrchestrationRunResult {
  /** Present when the input parsed as a valid orchestration document. */
  orchestrationId?: string;
  outcome: OrchestrationOutcome;
  detail?: string;
  /** True when any attached terminal adapter threw during cleanup. */
  cleanupFailed?: boolean;
  steps: OrchestrationStepResult[];
}

/** The playback path for stored projects. It never calls a target adapter. */
export interface OrchestrationPlayback {
  /** True when the referenced project exists and its version can be played. */
  resolve(reference: OrchestrationProjectReference): boolean | Promise<boolean>;
  /** Play the resolved project through its normal playback path. */
  play(reference: OrchestrationProjectReference, options: { signal?: AbortSignal }): Promise<void>;
}

export interface OrchestrationRunnerOptions {
  playback: OrchestrationPlayback;
  /** Resolve a private local terminal profile by id. Returns undefined when missing. */
  resolveProfile(profileId: string): TerminalProfile | undefined;
  /** Create the terminal adapter for a declared target. Called only when a step needs it. */
  createAdapter(target: OrchestrationTerminalTarget, profile: TerminalProfile): TerminalAdapter;
  /** Present a consequential action to the user. Absent means unattended. */
  confirm?: (action: TerminalAction, reasons: string[]) => Promise<boolean>;
  /**
   * Called when the runner starts a step, before it runs or is refused. A
   * listener failure is ignored and never changes the run result.
   */
  onStepStart?: (step: OrchestrationStep, index: number) => void;
  signal?: AbortSignal;
}

const MAX_DETAIL_LENGTH = 300;

function boundedDetail(value: string | undefined, fallback: string): string {
  const text = value?.trim() ?? '';
  if (text.length === 0) return fallback;
  return text.length <= MAX_DETAIL_LENGTH ? text : `${text.slice(0, MAX_DETAIL_LENGTH - 1)}…`;
}

/**
 * Run one orchestration document through the policy engine and the target
 * adapter contract. Playback steps call only the injected playback path and
 * never touch an adapter. Terminal actions are classified and decided again at
 * dispatch, including the exact allowlist and secret checks. There is no
 * automatic retry and no automatic reset. Cleanup runs for every attached
 * adapter, including after failure, stop and cancellation.
 */
export async function runOrchestration(
  input: unknown,
  options: OrchestrationRunnerOptions,
): Promise<OrchestrationRunResult> {
  const parsed = safeParseOrchestration(input);
  if (!parsed.success) {
    return { outcome: 'failed', detail: 'The orchestration document is invalid.', steps: [] };
  }
  const document = parsed.data;
  const steps: OrchestrationStepResult[] = document.steps.map((step) => ({
    id: step.id,
    type: step.type,
    status: 'skipped',
  }));

  if (options.signal?.aborted) {
    return {
      orchestrationId: document.id,
      outcome: 'stopped',
      detail: 'Stopped before step 1.',
      steps,
    };
  }

  const rejectBeforeStart = (detail: string): OrchestrationRunResult => ({
    orchestrationId: document.id,
    outcome: 'failed',
    detail,
    steps,
  });

  const targets = new Map(document.targets.map((target) => [target.id, target]));
  const profiles = new Map<string, TerminalProfile>();
  for (const target of document.targets) {
    const issue = terminalAllowlistIssue(target.allowCommands);
    if (issue !== undefined) return rejectBeforeStart(issue);
    let profile: TerminalProfile | undefined;
    try {
      profile = options.resolveProfile(target.profileId);
    } catch {
      profile = undefined;
    }
    if (profile === undefined || profile.id !== target.profileId) {
      return rejectBeforeStart(`Terminal profile "${target.profileId}" is not available.`);
    }
    profiles.set(target.id, profile);
  }
  for (const step of document.steps) {
    if (step.type !== 'playback') continue;
    let available: boolean;
    try {
      available = await options.playback.resolve(step.project);
    } catch {
      available = false;
    }
    if (!available) {
      return rejectBeforeStart(`Step "${step.id}" references an unavailable project.`);
    }
  }

  const adapters = new Map<string, TerminalAdapter>();
  const attachedOrder: string[] = [];
  const failedTargets = new Set<string>();
  let outcome: OrchestrationOutcome = 'completed';
  let detail: string | undefined;
  let cleanupFailed = false;

  const failStep = (record: OrchestrationStepResult, message: string): boolean => {
    record.status = 'failed';
    record.detail = message;
    outcome = 'failed';
    if (detail === undefined) detail = `Step "${record.id}" failed.`;
    return document.failurePolicy === 'stop';
  };
  const refuseStep = (record: OrchestrationStepResult, message: string): boolean => {
    record.status = 'refused';
    record.detail = message;
    outcome = 'failed';
    if (detail === undefined) detail = `Step "${record.id}" was refused.`;
    return document.failurePolicy === 'stop';
  };
  const cleanupAll = async (): Promise<void> => {
    for (const targetId of attachedOrder) {
      const adapter = adapters.get(targetId);
      if (adapter === undefined) continue;
      try {
        await adapter.cleanup();
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed && outcome === 'completed') {
      outcome = 'failed';
      detail = 'Terminal cleanup failed.';
    }
  };

  try {
    for (let index = 0; index < document.steps.length; index += 1) {
      const step = document.steps[index]!;
      const record = steps[index]!;
      if (options.signal?.aborted) {
        outcome = 'stopped';
        detail = `Stopped before step "${step.id}".`;
        break;
      }
      if (options.onStepStart !== undefined) {
        try {
          options.onStepStart(step, index);
        } catch {
          // A live progress listener never stops or changes a run.
        }
      }
      const signalOptions = options.signal === undefined ? {} : { signal: options.signal };

      if (step.type === 'playback') {
        try {
          await options.playback.play(step.project, signalOptions);
          record.status = 'executed';
          if (options.signal?.aborted) {
            outcome = 'stopped';
            detail = `Stopped after step "${step.id}".`;
            break;
          }
        } catch {
          if (options.signal?.aborted) {
            record.status = 'cancelled';
            outcome = 'stopped';
            detail = `Stopped during step "${step.id}".`;
            break;
          }
          if (failStep(record, 'The playback step failed.')) break;
        }
        continue;
      }

      const target = targets.get(step.target);
      const profile = profiles.get(step.target);
      if (target === undefined || profile === undefined) {
        if (refuseStep(record, 'The terminal target is not bound.')) break;
        continue;
      }
      const parsedAction = terminalActionSchema.safeParse({
        ...step.action,
        kind: 'terminal',
        id: step.id,
      });
      if (!parsedAction.success) {
        if (failStep(record, 'The terminal action is invalid.')) break;
        continue;
      }
      const action = parsedAction.data;
      const context: PolicyContext = {
        app: 'terminal',
        unattended: options.confirm === undefined,
        terminal: {
          allowCommands: target.allowCommands,
          ...(profile.allowUnattendedCommands === undefined
            ? {}
            : { allowUnattendedCommands: profile.allowUnattendedCommands }),
        },
      };
      const policy = decidePolicy(action, context);
      record.policy = policy;

      if (options.signal?.aborted) {
        record.status = 'cancelled';
        outcome = 'stopped';
        detail = `Stopped before step "${step.id}".`;
        break;
      }
      if (policy.decision === 'deny') {
        const reason =
          policy.reasons[policy.reasons.length - 1] ?? 'The action was denied by policy.';
        if (refuseStep(record, reason)) break;
        continue;
      }
      if (policy.decision === 'confirm') {
        let confirmed = false;
        if (options.confirm !== undefined) {
          try {
            confirmed = await options.confirm(action, policy.reasons);
          } catch {
            confirmed = false;
          }
        }
        if (options.signal?.aborted) {
          record.status = 'cancelled';
          outcome = 'stopped';
          detail = `Stopped before step "${step.id}".`;
          break;
        }
        if (!confirmed) {
          if (refuseStep(record, 'The action was not confirmed.')) break;
          continue;
        }
      }
      if (options.signal?.aborted) {
        record.status = 'cancelled';
        outcome = 'stopped';
        detail = `Stopped before step "${step.id}".`;
        break;
      }

      if (failedTargets.has(step.target)) {
        if (failStep(record, 'The terminal target did not start.')) break;
        continue;
      }
      let adapter = adapters.get(step.target);
      if (adapter === undefined) {
        try {
          adapter = options.createAdapter(target, profile);
        } catch {
          failedTargets.add(step.target);
          if (failStep(record, 'The terminal adapter could not be created.')) break;
          continue;
        }
        adapters.set(step.target, adapter);
        attachedOrder.push(step.target);
        let launched: TargetResult;
        try {
          launched = await adapter.launchOrAttach(profile, signalOptions);
        } catch {
          launched = { ok: false };
        }
        if (!launched.ok) {
          failedTargets.add(step.target);
          if (options.signal?.aborted) {
            record.status = 'cancelled';
            outcome = 'stopped';
            detail = `Stopped while starting step "${step.id}".`;
            break;
          }
          const message = boundedDetail(launched.detail, 'The terminal could not be started.');
          if (failStep(record, message)) break;
          continue;
        }
      }

      let result: TargetResult;
      try {
        if (action.operation === 'waitFor') {
          result = await adapter.synchronize(
            { operation: 'waitFor', text: action.text, timeoutMs: action.timeoutMs },
            signalOptions,
          );
        } else {
          result = await adapter.interact(action, signalOptions);
        }
      } catch {
        result = { ok: false };
      }
      if (!result.ok) {
        if (options.signal?.aborted) {
          record.status = 'cancelled';
          outcome = 'stopped';
          detail = `Stopped during step "${step.id}".`;
          break;
        }
        const message = boundedDetail(result.detail, 'The terminal action failed.');
        if (failStep(record, message)) break;
        continue;
      }
      record.status = 'executed';
      if (options.signal?.aborted) {
        outcome = 'stopped';
        detail = `Stopped after step "${step.id}".`;
        break;
      }
    }
  } finally {
    await cleanupAll();
  }

  return {
    orchestrationId: document.id,
    outcome,
    ...(detail === undefined ? {} : { detail }),
    ...(cleanupFailed ? { cleanupFailed: true } : {}),
    steps,
  };
}
