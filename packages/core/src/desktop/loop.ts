import {
  agentActionSchema,
  agentSessionSchema,
  type ActionResult,
  type AgentAction,
  type AgentSession,
  type JournalEntry,
} from '@journey/protocol';
import {
  InputArbiter,
  decidePolicy,
  redactJournalEntry,
  type PolicyContext,
  type PolicyResult,
} from './policy.js';
import type { DesktopSurface, DesktopWindow } from './surface.js';

export interface PlannerInput {
  instruction: string;
  frontWindow?: DesktopWindow;
  windows: DesktopWindow[];
  history: JournalEntry[];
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
  platform?: 'windows' | 'macos' | 'linux';
  /** Hard bound on dispatched actions; the default is 25. */
  maxActions?: number;
  /** Present a consequential action to the user. Absent means unattended. */
  confirm?: (action: AgentAction, reasons: string[]) => Promise<boolean>;
  arbiter?: InputArbiter;
  /** Aborts the session before the next action is dispatched. */
  signal?: AbortSignal;
  now?: () => Date;
}

const DEFAULT_MAX_ACTIONS = 25;

function journalEntry(
  action: AgentAction,
  front: DesktopWindow | undefined,
  policy: PolicyResult,
  result: ActionResult,
  durationMs?: number,
): JournalEntry {
  return redactJournalEntry({
    action,
    ...(front?.app ? { app: front.app } : {}),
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

  for (let index = 0; index < maxActions; index++) {
    if (options.signal?.aborted) {
      outcome = 'stopped';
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
      break;
    }
    if (proposed === undefined) break;

    const parsed = agentActionSchema.safeParse(proposed);
    if (!parsed.success) {
      outcome = 'failed';
      break;
    }
    // The loop owns ids so a model cannot create duplicates or reuse one.
    const action: AgentAction = { ...parsed.data, id: `a${index + 1}` };

    const context: PolicyContext = {
      ...(front?.app ? { app: front.app } : {}),
      unattended: options.confirm === undefined,
    };
    const policy = decidePolicy(action, context);

    if (arbiter.isEngaged || !arbiter.canDispatch()) {
      entries.push(journalEntry(action, front, policy, 'cancelled'));
      outcome = 'stopped';
      break;
    }

    if (policy.decision === 'deny') {
      entries.push(journalEntry(action, front, policy, 'refused'));
      continue;
    }

    if (policy.decision === 'confirm') {
      const confirmed = options.confirm ? await options.confirm(action, policy.reasons) : false;
      if (!confirmed) {
        entries.push(journalEntry(action, front, policy, 'refused'));
        continue;
      }
    }

    if (options.signal?.aborted) {
      entries.push(journalEntry(action, front, policy, 'cancelled'));
      outcome = 'stopped';
      break;
    }

    const started = Date.now();
    const result = await surface.perform(action);
    entries.push(
      journalEntry(action, front, policy, result.ok ? 'executed' : 'failed', Date.now() - started),
    );
    if (index === maxActions - 1) outcome = 'stopped';
  }

  return agentSessionSchema.parse({
    schemaVersion: 1,
    kind: 'agent.session',
    id: options.sessionId,
    createdAt: now().toISOString(),
    platform: options.platform ?? 'windows',
    instruction,
    model: options.model,
    entries,
    outcome,
  });
}
