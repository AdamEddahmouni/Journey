/**
 * Pure candidate scoring for the deterministic planner.
 *
 * Every ranked interaction gets a total score and four documented dimensions:
 * visibility, novelty, content value and risk. Keeping the arithmetic and the
 * tie breaks in one module makes the planner's choices reviewable without a
 * browser and lets tests check the ranking rules directly.
 */

import type { JourneyStep } from '@journey/protocol';
import type { DiscoveredElement } from '../explorer/index.js';
import { elementKey } from '../identity.js';
import { looksSensitiveValue, redactTextForAi, redactUrlForAi } from '../privacy.js';

/** The four documented dimensions behind a candidate's score. */
export interface CandidateDimensions {
  /** Can the viewer see the control without scrolling? */
  visibility: number;
  /** Is the control new to this demonstration? */
  novelty: number;
  /** How much state or content the interaction reveals. */
  contentValue: number;
  /** Prerequisites and ambiguity that make the step less dependable. */
  risk: number;
}

/** Explicit demonstration value of one candidate control, with its reasons. */
export interface CandidateScore {
  /** Sum of the four dimensions. */
  score: number;
  reasons: string[];
  dimensions: CandidateDimensions;
}

export interface ScoringContext {
  goalControls?: readonly string[];
  index?: number;
  total?: number;
  /** True when this control was already demonstrated earlier in the plan. */
  shown?: boolean;
}

export function isViewSwitch(element: DiscoveredElement): boolean {
  return element.role === 'tab' || element.state.selected !== undefined;
}

export function isToggle(element: DiscoveredElement): boolean {
  return (
    element.state.expanded !== undefined ||
    element.state.pressed !== undefined ||
    element.role === 'menuitem'
  );
}

/**
 * Explicit demonstration value of one discovered control. The features are
 * deliberately few and documented so a reviewer can justify every step:
 * the kind of state it changes and how descriptive it is (content value),
 * whether the objective named it, whether it is already in view (visibility),
 * whether it was already demonstrated (novelty), and its prerequisites and
 * ambiguity (risk).
 */
export function scoreCandidate(
  element: DiscoveredElement,
  context: ScoringContext = {},
): CandidateScore {
  const reasons: string[] = [];
  const dimensions: CandidateDimensions = {
    visibility: 0,
    novelty: 0,
    contentValue: 0,
    risk: 0,
  };
  if (isViewSwitch(element)) {
    dimensions.contentValue += 5;
    reasons.push('reveals a view');
  } else if (isToggle(element)) {
    dimensions.contentValue += 3;
    reasons.push('disclosure');
  } else if (
    ['checkbox', 'radio', 'switch', 'combobox'].includes(element.role) ||
    element.tag === 'select'
  ) {
    dimensions.contentValue += 4;
    reasons.push('changes application state');
  } else if (['textbox', 'searchbox', 'spinbutton'].includes(element.role)) {
    dimensions.contentValue += 3;
    reasons.push('accepts input');
  } else if (element.role === 'button') {
    dimensions.contentValue += 2;
    reasons.push('action');
  } else if (element.role === 'link') {
    dimensions.contentValue += 1;
    reasons.push('navigation');
  }
  if (context.goalControls?.includes(elementKey(element))) {
    dimensions.contentValue += 4;
    reasons.push('matches the objective');
  }
  if (element.name.length >= 12) {
    dimensions.contentValue += 1;
    reasons.push('descriptive label');
  } else if (element.name.length <= 3) {
    dimensions.contentValue -= 1;
    reasons.push('vague label');
  }
  if (context.index !== undefined && context.total !== undefined && context.total > 0) {
    // Earlier content is more likely to be what a viewer needs first.
    dimensions.contentValue += Math.max(0, 1 - context.index / context.total);
  }
  if (element.inViewport) {
    dimensions.visibility += 1;
    reasons.push('already in view');
  }
  if (context.shown) {
    dimensions.novelty -= 4;
    reasons.push('already demonstrated');
  }
  if (element.unique) {
    dimensions.risk += 1;
    reasons.push('unambiguous');
  }
  if (element.requires) {
    dimensions.risk -= 2;
    reasons.push('needs a prerequisite');
  }
  return {
    score: dimensions.visibility + dimensions.novelty + dimensions.contentValue + dimensions.risk,
    reasons,
    dimensions,
  };
}

/** A scored candidate with an optional objective clause priority (lower first). */
export interface RankedCandidate {
  element: DiscoveredElement;
  score: number;
  rank?: number;
}

/**
 * Stable ordering for candidate controls: objective clause order, then score,
 * then document position, then accessible name. JavaScript's stable sort keeps
 * the original document order when every key is equal.
 */
export function compareCandidateOrder(a: RankedCandidate, b: RankedCandidate): number {
  return (
    (a.rank ?? 0) - (b.rank ?? 0) ||
    b.score - a.score ||
    a.element.top - b.element.top ||
    a.element.name.localeCompare(b.element.name)
  );
}

/** Return a new array ordered by `compareCandidateOrder`. */
export function rankCandidates<T extends RankedCandidate>(entries: readonly T[]): T[] {
  return [...entries].sort(compareCandidateOrder);
}

/** The winning candidate under `compareCandidateOrder`, if any. */
export function bestCandidate<T extends RankedCandidate>(entries: readonly T[]): T | undefined {
  return rankCandidates(entries)[0];
}

/**
 * Human-readable identity of one candidate target. Explanations can be shared
 * or exported, so emails, tokens and other secret-looking text in the
 * accessible name are masked; ordinary labels stay readable.
 */
export function describeElement(element: DiscoveredElement): string {
  const redacted = redactTextForAi(element.name);
  const name = looksSensitiveValue(redacted) ? '[redacted]' : redacted;
  return `${element.role} "${name}"`;
}

/** The deterministic rule that placed the chosen interaction first. */
export type InteractionDecisionRule =
  | 'objective-order'
  | 'highest-score'
  | 'document-order'
  | 'alphabetical-name'
  | 'discovery-order'
  | 'only-candidate'
  | 'prerequisite'
  | 'dialog-dismissal'
  | 'page-transition';

/** One side of a ranked interaction choice: what it is, its score and why. */
export interface InteractionOutcome {
  /** Control description, or a page URL when the choice was a page transition. */
  target: string;
  score: number;
  reasons: string[];
  /** Why this outcome lost to the chosen one; present on alternatives only. */
  rejectionReason?: string;
}

/** Why a control was left out of the planned interactions. */
export type ExcludedInteractionReason =
  | 'viewer-excluded'
  | 'sensitive'
  | 'disabled'
  | 'hidden-without-prerequisite'
  | 'ambiguous-duplicate'
  | 'truncated-name'
  | 'not-targetable'
  | 'already-satisfied';

/** One discovered control the planner deliberately did not target, and why. */
export interface ExcludedInteraction {
  pageUrl: string;
  /** Redacted control description. */
  target: string;
  reasons: ExcludedInteractionReason[];
  /** How many discovered controls share this page, target and exclusion reasons. */
  count: number;
}

/** Why one ranked interaction won, what it beat and what counts as success. */
export interface InteractionExplanation {
  pageUrl: string;
  /** Id of the step the chosen interaction produced. */
  stepId: string;
  action: JourneyStep['action'];
  chosen: InteractionOutcome;
  /** The deterministic tie-breaking rule that selected the winner. */
  decisionRule: InteractionDecisionRule;
  /** Other ranked candidates, strongest first; page transitions record considered pages. */
  alternatives: InteractionOutcome[];
  successCondition: string;
  /**
   * Planning only predicts that the success condition will hold. It has not
   * been verified on the application; runtime outcomes belong to a run.
   */
  successConditionStatus: 'predicted';
}

interface ComparisonCandidate {
  element: Pick<DiscoveredElement, 'top' | 'name'>;
  score: number;
  rank?: number | undefined;
}

/** The deterministic ordering rule that placed `chosen` before `runnerUp`. */
export function decisionRuleFor(
  chosen: ComparisonCandidate,
  runnerUp: ComparisonCandidate | undefined,
): InteractionDecisionRule {
  if (!runnerUp) return 'only-candidate';
  if ((chosen.rank ?? 0) !== (runnerUp.rank ?? 0)) return 'objective-order';
  if (chosen.score !== runnerUp.score) return 'highest-score';
  if (chosen.element.top !== runnerUp.element.top) return 'document-order';
  if (chosen.element.name.localeCompare(runnerUp.element.name) !== 0) {
    return 'alphabetical-name';
  }
  return 'discovery-order';
}

/** Plain-language reason an alternative lost to the chosen candidate. */
export function rejectionReasonFor(
  chosen: ComparisonCandidate,
  alternative: ComparisonCandidate,
): string {
  switch (decisionRuleFor(chosen, alternative)) {
    case 'objective-order':
      return 'later objective clause';
    case 'highest-score':
      return 'lower score';
    case 'document-order':
      return 'later in document order';
    case 'alphabetical-name':
      return 'alphabetical tie-break';
    case 'discovery-order':
      return 'later discovery order';
    case 'only-candidate':
      return 'not selected';
    default:
      return 'not selected';
  }
}

/** Plain-language success condition for a planned step on one control. */
export function successConditionFor(
  element: DiscoveredElement,
  action: JourneyStep['action'],
): string {
  const target = describeElement(element);
  switch (action) {
    case 'type':
      return `The field ${target} contains the entered value.`;
    case 'select':
      return `The control ${target} selects its planned option.`;
    case 'click':
      if (element.role === 'menuitem') {
        return `The menu item ${target} activates its command.`;
      }
      if (element.role === 'menuitemcheckbox' || element.role === 'menuitemradio') {
        return `The menu item ${target} changes to its selected state.`;
      }
      if (['checkbox', 'radio', 'switch'].includes(element.role)) {
        return `The control ${target} changes to its selected state.`;
      }
      if (isViewSwitch(element)) return `The view controlled by ${target} becomes visible.`;
      if (isToggle(element)) return `The disclosure ${target} opens.`;
      if (element.role === 'link') {
        return element.href
          ? `The page at ${redactUrlForAi(element.href)} opens.`
          : `The link ${target} opens its target.`;
      }
      return `The action of ${target} completes.`;
    case 'scroll':
      return `The section ${target} is in view.`;
    case 'hover':
      return `The control ${target} shows its hover state.`;
    case 'focus':
      return `The control ${target} has focus.`;
    case 'navigate':
      return 'The planned page is open.';
    case 'wait':
      return 'The wait completes.';
    case 'assert':
      return `The target ${target} matches the asserted state.`;
  }
}
