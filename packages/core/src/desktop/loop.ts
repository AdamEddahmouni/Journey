import {
  agentActionSchema,
  agentSessionSchema,
  type ActionResult,
  type AgentAction,
  type AgentSession,
  type JournalEntry,
} from '@journey/protocol';
import type { AxExcerpt } from '../agent/context.js';
import {
  InputArbiter,
  decidePolicy,
  redactJournalEntry,
  type PolicyContext,
  type PolicyResult,
} from './policy.js';
import { agentPlatform, type AgentPlatform } from './platform.js';
import type { DesktopSurface, DesktopWindow } from './surface.js';

export interface PlannerInput {
  instruction: string;
  frontWindow?: DesktopWindow;
  windows: DesktopWindow[];
  history: JournalEntry[];
  /** A bounded, untrusted accessibility excerpt of the front window, when available. */
  ax?: AxExcerpt;
}

/**
 * Proposes the next action, or undefined when the task is done. Model output
 * is untrusted: the loop validates it against the protocol before anything.
 */
export interface AgentPlanner {
  propose(input: PlannerInput): Promise<unknown | undefined>;
}

export interface RunAgentSessionOptions {
  sessionId: string;
  instruction: string;
  surface: DesktopSurface;
  planner: AgentPlanner;
  model: { provider: string; name: string };
  platform?: AgentPlatform;
  /** Hard bound on dispatched actions; the default is 25. */
  maxActions?: number;
  /** Present a consequential action to the user. Absent means unattended. */
  confirm?: (action: AgentAction, reasons: string[]) => Promise<boolean>;
  arbiter?: InputArbiter;
  /** Cooperative cancellation, checked before proposing and before dispatch. */
  signal?: AbortSignal;
  now?: () => Date;
}

const DEFAULT_MAX_ACTIONS = 25;

function journalEntry(
  action: AgentAction,
  front: DesktopWindow | undefined,
  policy: PolicyResult,
  result: ActionResult,
  startedAt: Date,
  durationMs?: number,
): JournalEntry {
  return redactJournalEntry({
    action,
    ...(front?.app ? { app: front.app } : {}),
    startedAt: startedAt.toISOString(),
    risk: policy.risk,
    decision: policy.decision,
    result,
    ...(durationMs === undefined ? {} : { durationMs }),
  });
}

/**
 * Run one bounded session: propose, validate, classify, confirm, perform,
 * journal. Returns a validated session document; it never returns raw model
 * output and never lets an unvalidated action reach the surface.
 */
export async function runAgentSession(options: RunAgentSessionOptions): Promise<AgentSession> {
  const { surface, planner, instruction } = options;
  const maxActions = options.maxActions ?? DEFAULT_MAX_ACTIONS;
  const arbiter = options.arbiter ?? new InputArbiter();
  const now = options.now ?? (() => new Date());
  const entries: JournalEntry[] = [];
  let outcome: 'completed' | 'stopped' | 'failed' = 'completed';
  let outcomeDetail: string | undefined;

  for (let index = 0; index < maxActions; index++) {
    if (options.signal?.aborted) {
      outcome = 'stopped';
      outcomeDetail = 'Stopped before dispatch.';
      break;
    }
    const front = await surface.frontWindow();
    const windows = await surface.listWindows();
    let proposed: unknown;
    try {
      proposed = await planner.propose({
        instruction,
        ...(front ? { frontWindow: front } : {}),
        windows,
        history: [...entries],
      });
    } catch {
      outcome = 'failed';
      outcomeDetail = 'The planner failed.';
      break;
    }
    if (proposed === undefined) break;

    const parsed = agentActionSchema.safeParse(proposed);
    if (!parsed.success) {
      outcome = 'failed';
      outcomeDetail = 'The model proposed an invalid action.';
      break;
    }
    // The loop owns ids so a model cannot create duplicates or reuse one.
    const action: AgentAction = { ...parsed.data, id: `a${index + 1}` };

    const context: PolicyContext = {
      ...(front?.app ? { app: front.app } : {}),
      unattended: options.confirm === undefined,
    };
    const policy = decidePolicy(action, context);

    if (options.signal?.aborted || arbiter.isEngaged || !arbiter.canDispatch()) {
      entries.push(journalEntry(action, front, policy, 'cancelled', now()));
      outcome = 'stopped';
      outcomeDetail = 'Stopped before dispatch.';
      break;
    }

    if (policy.decision === 'deny') {
      entries.push(journalEntry(action, front, policy, 'refused', now()));
      continue;
    }

    if (policy.decision === 'confirm') {
      const confirmed = options.confirm ? await options.confirm(action, policy.reasons) : false;
      if (!confirmed) {
        entries.push(journalEntry(action, front, policy, 'refused', now()));
        continue;
      }
    }

    if (options.signal?.aborted) {
      entries.push(journalEntry(action, front, policy, 'cancelled', now()));
      outcome = 'stopped';
      break;
    }

    const started = Date.now();
    const result = await surface.perform(action);
    entries.push(
      journalEntry(
        action,
        front,
        policy,
        result.ok ? 'executed' : 'failed',
        now(),
        Date.now() - started,
      ),
    );
    if (index === maxActions - 1) {
      outcome = 'stopped';
      outcomeDetail = 'The action bound was reached.';
    }
  }

  return agentSessionSchema.parse({
    schemaVersion: 1,
    kind: 'agent.session',
    id: options.sessionId,
    createdAt: now().toISOString(),
    platform: options.platform ?? agentPlatform(),
    instruction,
    model: options.model,
    entries,
    outcome,
    ...(outcomeDetail === undefined ? {} : { outcomeDetail }),
  });
}
