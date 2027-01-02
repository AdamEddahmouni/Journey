/**
 * Top-level Director planning entry point.
 *
 * Shared PlanRequest/PlanResult types and the mode dispatch for manual,
 * deterministic and AI-assisted planning. Every mode returns steps validated
 * at the same protocol and semantic boundary.
 */

import type { JourneyStep } from '@journey/protocol';
import {
  discover,
  discoveryTruncationMessage,
  DEFAULT_EXPLORER_OPTIONS,
  type DiscoveryResult,
} from '../explorer/index.js';
import { elapsedMs, type PlanTimings } from '../timings.js';
import { assertValidPlan, validateSteps } from '../validation/index.js';
import { aiEndpointIssue, type AiProviderConfig } from './ai-config.js';
import { planWithAiOutcome } from './ai.js';
import { DEFAULT_MAX_STEPS } from './constants.js';
import { interpretGoal } from './goal-intent.js';
import type { NarrativePlan } from './narrative-types.js';
import { planNarrativeDeterministic } from './narrative.js';
import { excludedIdentities, pruneNarrative, targetIdentity } from './selection.js';

export type PlannerMode = 'automatic' | 'ai' | 'manual';

export interface PlanRequest {
  url: string;
  /** Optional demonstration objective, e.g. "Show the onboarding flow". */
  goal?: string | undefined;
  mode: PlannerMode;
  /** Reuse an existing discovery instead of inspecting the app again. */
  discovery?: DiscoveryResult | undefined;
  /** Required (and only used) in manual mode. */
  manualSteps?: JourneyStep[] | undefined;
  ai?: AiProviderConfig | undefined;
  maxSteps?: number | undefined;
  /**
   * Serialized step targets (`JSON.stringify`) the user chose not to
   * demonstrate. The planner never targets them, and the AI output is filtered
   * by the same boundary. Discovery's own identity is `elementKey`; a target
   * is what a project actually stores, so that is what exclusion matches.
   */
  exclude?: string[] | undefined;
  /** Rough demonstration length; scales how much of each page is toured. */
  targetDurationMs?: number | undefined;
  explorerTimeoutMs?: number | undefined;
  /** Page budget for discovery (default: the explorer's 10). */
  explorerMaxPages?: number | undefined;
  /** Link-depth budget for discovery (default: the explorer's 2). */
  explorerMaxDepth?: number | undefined;
  /** Authorized session state file for discovering behind a login. */
  storageState?: string | undefined;
  /** Opt-in no-side-effects guard for discovery inside planning. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` allowlist entries for the guard. */
  allowRequests?: readonly string[] | undefined;
  /** Cancels discovery and the AI request; an aborted plan rejects. */
  signal?: AbortSignal | undefined;
}

export interface PlanResult {
  steps: JourneyStep[];
  planner: PlannerMode;
  /** Human-readable notes: fallbacks, dropped AI proposals, and so on. */
  notes: string[];
  /**
   * The deterministic narrative behind the returned steps. Present when the
   * steps are the deterministic plan (automatic mode or an AI fallback);
   * absent when an AI plan was accepted, since scenes are its own.
   */
  narrative?: NarrativePlan;
  /** Local wall-clock phase durations for this call; never sent anywhere. */
  timings: PlanTimings;
}

export async function plan(request: PlanRequest): Promise<PlanResult> {
  const maxSteps = request.maxSteps ?? DEFAULT_MAX_STEPS;
  const startedAt = performance.now();
  request.signal?.throwIfAborted();

  if (request.mode === 'manual') {
    const planningStartedAt = performance.now();
    const steps = request.manualSteps ?? [];
    assertValidPlan(steps, { targetUrl: request.url });
    return {
      steps,
      planner: 'manual',
      notes: [],
      timings: {
        discoveryMs: 0,
        planningMs: elapsedMs(planningStartedAt),
        planTotalMs: elapsedMs(startedAt),
      },
    };
  }

  const discoveryStartedAt = performance.now();
  let discovery: DiscoveryResult;
  if (request.discovery) {
    discovery = request.discovery;
  } else {
    discovery = await discover(request.url, {
      ...DEFAULT_EXPLORER_OPTIONS,
      timeoutMs: request.explorerTimeoutMs ?? DEFAULT_EXPLORER_OPTIONS.timeoutMs,
      maxPages: request.explorerMaxPages ?? DEFAULT_EXPLORER_OPTIONS.maxPages,
      maxDepth: request.explorerMaxDepth ?? DEFAULT_EXPLORER_OPTIONS.maxDepth,
      storageState: request.storageState,
      noSideEffects: request.noSideEffects,
      allowRequests: request.allowRequests,
      signal: request.signal,
    });
  }
  const discoveryMs = request.discovery ? 0 : elapsedMs(discoveryStartedAt);
  const planningStartedAt = performance.now();
  const timings = (): PlanTimings => ({
    discoveryMs,
    planningMs: elapsedMs(planningStartedAt),
    planTotalMs: elapsedMs(startedAt),
  });
  request.signal?.throwIfAborted();

  const narrative = planNarrativeDeterministic(discovery, maxSteps, request.goal, {
    targetDurationMs: request.targetDurationMs,
    ...(request.exclude ? { exclude: request.exclude } : {}),
  });
  const deterministic = narrative.steps;
  // Every mode, including every fallback, returns this same validated plan.
  const checkedDeterministic = keepValidSteps(deterministic, request.url);
  const safeDeterministic =
    checkedDeterministic.steps.length > 0 ? checkedDeterministic.steps : deterministic.slice(0, 1);
  // The returned steps may have been pruned; the narrative must not name a
  // step that is no longer in the plan.
  const keptIds = new Set(checkedDeterministic.steps.map((step) => step.id));
  const narrativeForResult: NarrativePlan =
    keptIds.size === deterministic.length ? narrative : pruneNarrative(narrative, keptIds);
  const intent = interpretGoal(request.goal, discovery);
  const goalNotes = request.goal ? [`Goal: ${intent.explanation}`] : [];
  const truncation = discoveryTruncationMessage(discovery.diagnostics);
  const discoveryNotes = truncation ? [truncation] : [];
  const fallbackNotes = [
    ...goalNotes,
    ...discoveryNotes,
    ...narrative.notes,
    ...checkedDeterministic.notes,
  ];

  if (request.mode === 'automatic') {
    return {
      steps: safeDeterministic,
      planner: 'automatic',
      notes: fallbackNotes,
      narrative: narrativeForResult,
      timings: timings(),
    };
  }

  if (!request.ai) {
    return {
      steps: safeDeterministic,
      planner: 'automatic',
      notes: [
        'AI planning requested without a configured provider; used deterministic planning.',
        ...fallbackNotes,
      ],
      narrative: narrativeForResult,
      timings: timings(),
    };
  }

  // A misconfigured provider is a configuration error, not a planning failure:
  // fail loudly instead of silently falling back with credentials at risk.
  const endpointIssue = aiEndpointIssue(request.ai.baseUrl);
  if (endpointIssue) throw new Error(endpointIssue);

  try {
    const outcome = await planWithAiOutcome(
      discovery,
      request.goal,
      request.ai,
      maxSteps,
      request.signal,
      request.exclude,
    );
    const excludedTargets = excludedIdentities(request.exclude);
    const accepted = keepValidSteps(
      outcome.steps.filter(
        (step) => !('target' in step) || !excludedTargets.has(targetIdentity(step.target)),
      ),
      request.url,
    );
    if (accepted.steps.length === 0) {
      return {
        steps: safeDeterministic,
        planner: 'automatic',
        notes: [
          'AI returned no valid steps; used deterministic planning.',
          ...fallbackNotes,
          ...outcome.notes,
          ...accepted.notes,
        ],
        narrative: narrativeForResult,
        timings: timings(),
      };
    }
    return {
      steps: accepted.steps,
      planner: 'ai',
      notes: [...discoveryNotes, ...outcome.notes, ...accepted.notes],
      timings: timings(),
    };
  } catch (error) {
    // A cancelled plan must not be disguised as a successful deterministic one.
    if (request.signal?.aborted) throw new Error('Planning cancelled.', { cause: error });
    return {
      steps: safeDeterministic,
      planner: 'automatic',
      notes: [
        `AI planning failed (${error instanceof Error ? error.message : String(error)}); used deterministic planning.`,
        ...fallbackNotes,
      ],
      narrative: narrativeForResult,
      timings: timings(),
    };
  }
}

/** Final belt-and-braces check after the AI plan is accepted. */
function keepValidSteps(
  steps: JourneyStep[],
  targetUrl: string,
): { steps: JourneyStep[]; notes: string[] } {
  const issues = validateSteps(steps, { targetUrl });
  const rejected = new Set(
    issues
      .filter((issue) => issue.severity === 'error' && issue.stepId)
      .map((issue) => issue.stepId),
  );
  const kept = steps.filter((step) => !rejected.has(step.id));
  const notes: string[] = [];
  if (rejected.size > 0) notes.push(`Dropped ${rejected.size} step(s) that failed validation.`);
  return { steps: kept, notes };
}
