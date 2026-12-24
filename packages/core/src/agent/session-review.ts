import type { ActionJournalEntry, AgentSession, JournalEntry } from '@journey/protocol';
import type { AgentPlanner } from '../desktop/loop.js';
import { isUnverifiedClick } from '../desktop/policy.js';

/** Aggregate counts over one session journal. */
export interface SessionSummary {
  total: number;
  executed: number;
  refused: number;
  failed: number;
  cancelled: number;
  /** Entries per application; entries without one count as "unknown". */
  byApp: Record<string, number>;
  /** Sum of the journaled action durations. */
  durationMs: number;
}

/** Summarize a session journal without mutating it. */
export function summarizeSession(session: AgentSession): SessionSummary {
  const counts: Record<JournalEntry['result'], number> = {
    executed: 0,
    refused: 0,
    failed: 0,
    cancelled: 0,
  };
  const byApp = new Map<string, number>();
  let durationMs = 0;

  for (const entry of session.entries) {
    counts[entry.result] += 1;
    const app = entry.app ?? 'unknown';
    byApp.set(app, (byApp.get(app) ?? 0) + 1);
    durationMs += entry.durationMs ?? 0;
  }

  return {
    total: session.entries.length,
    executed: counts.executed,
    refused: counts.refused,
    failed: counts.failed,
    cancelled: counts.cancelled,
    byApp: Object.fromEntries(byApp),
    durationMs,
  };
}

/**
 * Select the journal entries worth replaying: only actions that actually
 * executed, consequential ones only when explicitly requested, and never an
 * unverified vision click, whose confirmation gate would otherwise be lost.
 */
export function planReplay(
  session: AgentSession,
  options: { includeConsequential?: boolean } = {},
): { entries: ActionJournalEntry[]; skipped: number } {
  const entries = session.entries.filter((entry): entry is ActionJournalEntry => {
    if (!('action' in entry)) return false;
    if (isUnverifiedClick(entry.action, entry.grounding)) return false;
    if (entry.result !== 'executed') return false;
    return entry.risk !== 'consequential' || options.includeConsequential === true;
  });
  return { entries, skipped: session.entries.length - entries.length };
}

/**
 * Replays journaled actions in order, then stops. The planner only proposes:
 * the loop re-applies the policy to every proposal, so replaying a
 * consequential action still requires confirmation (and is denied when
 * unattended). The planner never bypasses that gate.
 */
export function createReplayPlanner(entries: JournalEntry[]): AgentPlanner {
  const queue = [...entries];
  return {
    async propose() {
      for (;;) {
        const entry = queue.shift();
        // planReplay never selects a refusal, but a raw journal might: stop
        // rather than skip past an entry that was never an action.
        if (entry === undefined || !('action' in entry)) return undefined;
        // A raw journal can still carry an unverified vision click; skip it so
        // replay cannot bypass the confirmation gate.
        if (isUnverifiedClick(entry.action, entry.grounding)) continue;
        return entry.action;
      }
    },
  };
}
