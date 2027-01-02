/**
 * Director - demonstration planning.
 *
 * Turns discovery results and an optional objective into a validated,
 * ordered sequence of presentation steps. Three modes share one output
 * schema and one validation boundary: deterministic automatic planning,
 * optional AI-assisted planning and manual editing. AI never controls the
 * browser directly.
 *
 * The public entrypoint re-exports the focused modules: goal interpretation,
 * AI provider configuration and validation, deterministic narrative planning,
 * the per-page tour, selection helpers and the plan dispatcher.
 */

// Re-exported for the engine's public surface; the definition is shared with
// Studio so both agree on a step's span (see @journey/protocol duration.ts).
export { estimateStepDurationMs } from '@journey/protocol';

export type { GoalProgress, GoalStatus, PrerequisiteChain } from './goal-progress.js';

export {
  bestCandidate,
  compareCandidateOrder,
  isToggle,
  isViewSwitch,
  rankCandidates,
  scoreCandidate,
  type CandidateDimensions,
  type CandidateScore,
  type RankedCandidate,
  type ScoringContext,
} from './scoring.js';

export type { PlannerMode, PlanRequest, PlanResult } from './plan.js';
export { plan } from './plan.js';

export type { GoalCategory, GoalIntent } from './goal-intent.js';
export { interpretGoal } from './goal-intent.js';

export type { AiProviderConfig } from './ai-config.js';
export { aiProviderFromEnv, describeAiEndpoint, aiEndpointIssue } from './ai-config.js';

export type {
  NarrativeScene,
  NarrativePlan,
  NarrativeDecision,
  NarrativeDiagnostics,
} from './narrative-types.js';
export type { NarrativePlanOptions } from './narrative.js';
export { planDeterministic, planNarrativeDeterministic } from './narrative.js';

export { syntheticValueFor } from './selection.js';
export { planWithAi } from './ai.js';
