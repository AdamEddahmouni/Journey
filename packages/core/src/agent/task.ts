import {
  agentActionSchema,
  type ActionJournalEntry,
  type AgentAction,
  type AgentSession,
  type AgentTask,
} from '@journey/protocol';
import type { AgentPlanner } from '../desktop/loop.js';
import { isUnverifiedClick } from '../desktop/policy.js';

/** A supplied input value; numbers and booleans are stringified on use. */
export type TaskValues = Record<string, string | number | boolean>;

/** Matches `{{name}}` (surrounding whitespace is tolerated) inside a string. */
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

/** Recursively replace placeholders in every string of a JSON-like value. */
function substitute(value: unknown, resolve: (name: string) => string): unknown {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER, (_match, name: string) => resolve(name.trim()));
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitute(item, resolve));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [key, substitute(entry, resolve)]),
    );
  }
  return value;
}

/**
 * Resolve a task's placeholders into concrete actions: a supplied value wins,
 * then the input's default, and an unresolved placeholder is an error rather
 * than a literal left in the action. Every result is validated.
 */
export function resolveTask(task: AgentTask, values: TaskValues): AgentAction[] {
  const defaults = new Map(task.inputs.map((input) => [input.name, input.defaultValue]));

  const resolve = (name: string): string => {
    const supplied = values[name];
    if (supplied !== undefined) return String(supplied);
    const fallback = defaults.get(name);
    if (fallback !== undefined) return String(fallback);
    throw new Error(`No value for placeholder "{{${name}}}"`);
  };

  return task.steps.map((step) => agentActionSchema.parse(substitute(step.action, resolve)));
}

/**
 * Record the executed part of a session as a task. Refused, failed and
 * cancelled entries are left out, and so is an unverified vision click because
 * a task cannot carry its confirmation gate; actions are re-numbered from a1
 * so the task has its own stable ids. A session with nothing executed cannot
 * become a task, because a task needs at least one step.
 */
export function recordTask(session: AgentSession, meta: { name: string }): AgentTask {
  const executed = session.entries.filter(
    (entry): entry is ActionJournalEntry =>
      entry.result === 'executed' &&
      'action' in entry &&
      !isUnverifiedClick(entry.action, entry.grounding),
  );
  if (executed.length === 0) {
    throw new Error('Cannot record a task from a session with no executed actions');
  }
  return {
    schemaVersion: 1,
    kind: 'agent.task',
    id: session.id,
    name: meta.name,
    createdAt: session.createdAt,
    platform: session.platform,
    inputs: [],
    steps: executed.map((entry, index) => ({
      action: agentActionSchema.parse({ ...entry.action, id: `a${index + 1}` }),
    })),
  };
}

/** A planner that replays a task once, in order, then reports it is done. */
export function createTaskPlanner(task: AgentTask, values: TaskValues): AgentPlanner {
  const actions = resolveTask(task, values);
  let next = 0;
  return {
    async propose(): Promise<unknown | undefined> {
      const action = actions[next];
      next += 1;
      return action;
    },
  };
}
