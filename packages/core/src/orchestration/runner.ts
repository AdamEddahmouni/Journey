import {
  safeParseOrchestration,
  stepSchema,
  terminalActionSchema,
  type JourneyStep,
  type OrchestrationBrowserTarget,
  type OrchestrationProjectReference,
  type OrchestrationStep,
  type OrchestrationTarget,
  type OrchestrationTerminalTarget,
  type TerminalAction,
} from '@journey/protocol';
import type { BrowserAdapter, BrowserTargetBinding } from '../actor/target-adapter.js';
import {
  decideBrowserPolicy,
  decidePolicy,
  terminalAllowlistIssue,
  type PolicyContext,
  type PolicyResult,
} from '../desktop/policy.js';
import type { TargetResult } from '../target/index.js';
import type { TerminalAdapter, TerminalProfile } from '../terminal/adapter.js';

export type OrchestrationStepStatus = 'executed' | 'failed' | 'refused' | 'skipped' | 'cancelled';
export type OrchestrationOutcome = 'completed' | 'stopped' | 'failed';

/** One live action a human may be asked to confirm: a terminal or browser action. */
export type OrchestrationConfirmationAction = TerminalAction | JourneyStep;

/** What happened to one orchestration step, in document order. */
export interface OrchestrationStepResult {
  id: string;
  type: OrchestrationStep['type'];
  status: OrchestrationStepStatus;
  detail?: string;
  /** Risk and policy decision for a live step that reached policy. */
  policy?: PolicyResult;
}

export interface OrchestrationRunResult {
  /** Present when the input parsed as a valid orchestration document. */
  orchestrationId?: string;
  outcome: OrchestrationOutcome;
  detail?: string;
  /** True when any attached target adapter threw during cleanup. */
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
  /**
   * Create the browser adapter for a declared browser target. Called only when
   * a browser step needs it. Required when the document declares a browser
   * target; absent means the runner refuses browser targets before step 1.
   */
  createBrowserAdapter?: (
    target: OrchestrationBrowserTarget,
    binding: BrowserTargetBinding,
  ) => BrowserAdapter;
  /** Binding used to launch a browser target. Defaults to `{ url: target.url }`. */
  browserBinding?: (target: OrchestrationBrowserTarget) => BrowserTargetBinding;
  /** Present a consequential action to the user. Absent means unattended. */
  confirm?: (action: OrchestrationConfirmationAction, reasons: string[]) => Promise<boolean>;
  /**
   * Called when the runner starts a step, before it runs or is refused. A
   * listener failure is ignored and never changes the run result.
   */
  onStepStart?: (step: OrchestrationStep, index: number) => void;
  signal?: AbortSignal;
  /**
   * Validate inputs and policy decisions without side effects: no playback
   * runs, no adapter is created or called and no confirmation is requested.
   * Steps that would run stay `skipped` with a dry-run detail; policy refusals
   * are still recorded as `refused` and fail the run.
   */
  dryRun?: boolean;
}

const MAX_DETAIL_LENGTH = 300;

type AttachedTarget =
  { family: 'terminal'; adapter: TerminalAdapter } | { family: 'browser'; adapter: BrowserAdapter };

function boundedDetail(value: string | undefined, fallback: string): string {
  const text = value?.trim() ?? '';
  if (text.length === 0) return fallback;
  return text.length <= MAX_DETAIL_LENGTH ? text : `${text.slice(0, MAX_DETAIL_LENGTH - 1)}…`;
}

/** Origin of a validated http(s) target URL; undefined when unreadable. */
function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

/**
 * Run one orchestration document through the policy engine and the target
 * adapter contract. Playback steps call only the injected playback path and
 * never touch an adapter. Live actions are classified and decided again at
 * dispatch, including terminal allowlist and secret checks and browser origin,
 * sensitive-field and consequential checks. There is no automatic retry and no
 * automatic reset. Cleanup runs for every attached adapter, including after
 * failure, stop and cancellation. With `dryRun`, inputs and policy are checked
 * without launching adapters, playing projects or asking for confirmation.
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
  const dryRun = options.dryRun === true;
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

  const targets = new Map<string, OrchestrationTarget>(
    document.targets.map((target) => [target.id, target]),
  );
  const profiles = new Map<string, TerminalProfile>();
  for (const target of document.targets) {
    if (target.family === 'browser') {
      if (options.createBrowserAdapter === undefined) {
        return rejectBeforeStart('Browser targets are not supported by this runner.');
      }
      continue;
    }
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

  const adapters = new Map<string, AttachedTarget>();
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
      const attached = adapters.get(targetId);
      if (attached === undefined) continue;
      try {
        await attached.adapter.cleanup();
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed && outcome === 'completed') {
      outcome = 'failed';
      detail = 'Target cleanup failed.';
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
        if (dryRun) {
          record.detail = 'Dry run: would play the stored project.';
          continue;
        }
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

      if (step.type === 'browser') {
        const target = targets.get(step.target);
        if (target === undefined || target.family !== 'browser') {
          if (refuseStep(record, 'The browser target is not bound.')) break;
          continue;
        }
        const parsedStep = stepSchema.safeParse({ ...step.action, id: step.id });
        if (!parsedStep.success) {
          if (failStep(record, 'The browser action is invalid.')) break;
          continue;
        }
        const action = parsedStep.data;
        const approvedOrigin = originOf(target.url);
        const policy = decideBrowserPolicy(action, {
          approvedOrigins: approvedOrigin === undefined ? [] : [approvedOrigin],
          unattended: options.confirm === undefined,
        });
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
        if (dryRun) {
          record.detail =
            policy.decision === 'confirm'
              ? 'Dry run: would wait for confirmation.'
              : 'Dry run: would run.';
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
          if (failStep(record, 'The browser target did not start.')) break;
          continue;
        }
        let entry = adapters.get(step.target);
        if (entry === undefined) {
          let created: BrowserAdapter;
          let binding: BrowserTargetBinding;
          try {
            binding = options.browserBinding?.(target) ?? { url: target.url };
            const factory = options.createBrowserAdapter;
            if (factory === undefined) throw new Error('missing browser adapter factory');
            created = factory(target, binding);
          } catch {
            failedTargets.add(step.target);
            if (failStep(record, 'The browser adapter could not be created.')) break;
            continue;
          }
          entry = { family: 'browser', adapter: created };
          adapters.set(step.target, entry);
          attachedOrder.push(step.target);
          let launched: TargetResult;
          try {
            launched = await created.launchOrAttach(binding, signalOptions);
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
            const message = boundedDetail(launched.detail, 'The browser could not be started.');
            if (failStep(record, message)) break;
            continue;
          }
        }
        if (entry.family !== 'browser') {
          if (failStep(record, 'The browser target is not bound.')) break;
          continue;
        }
        const adapter = entry.adapter;
        let result: TargetResult;
        try {
          if (action.action === 'assert') {
            const verified = await adapter.verifyState(action, signalOptions);
            result = verified.ok
              ? verified.verified
                ? { ok: true }
                : { ok: false, detail: verified.detail ?? 'The assertion did not hold.' }
              : verified;
          } else if (action.action === 'wait') {
            result = await adapter.synchronize(action, signalOptions);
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
          const message = boundedDetail(result.detail, 'The browser action failed.');
          if (failStep(record, message)) break;
          continue;
        }
        record.status = 'executed';
        if (options.signal?.aborted) {
          outcome = 'stopped';
          detail = `Stopped after step "${step.id}".`;
          break;
        }
        continue;
      }

      const target = targets.get(step.target);
      const profile = profiles.get(step.target);
      if (target === undefined || target.family !== 'terminal' || profile === undefined) {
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
      if (dryRun) {
        record.detail =
          policy.decision === 'confirm'
            ? 'Dry run: would wait for confirmation.'
            : 'Dry run: would run.';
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
      let entry = adapters.get(step.target);
      if (entry === undefined) {
        let created: TerminalAdapter;
        try {
          created = options.createAdapter(target, profile);
        } catch {
          failedTargets.add(step.target);
          if (failStep(record, 'The terminal adapter could not be created.')) break;
          continue;
        }
        entry = { family: 'terminal', adapter: created };
        adapters.set(step.target, entry);
        attachedOrder.push(step.target);
        let launched: TargetResult;
        try {
          launched = await created.launchOrAttach(profile, signalOptions);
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
      if (entry.family !== 'terminal') {
        if (failStep(record, 'The terminal target is not bound.')) break;
        continue;
      }
      const adapter = entry.adapter;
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

  if (dryRun && outcome === 'completed') {
    detail = 'Dry run: no steps were run.';
  }

  return {
    orchestrationId: document.id,
    outcome,
    ...(detail === undefined ? {} : { detail }),
    ...(cleanupFailed ? { cleanupFailed: true } : {}),
    steps,
  };
}
