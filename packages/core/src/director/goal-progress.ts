/**
 * Goal and prerequisite diagnostics for deterministic narratives.
 *
 * Kept pure and separate from the Director entrypoint: the planner records
 * which controls it acted on, and this module turns that record into
 * machine-readable goal progress and prerequisite-chain diagnostics. The
 * same rules decide whether a goal control was already satisfied at discovery.
 */

import type { DiscoveredElement, DiscoveredPage } from '../explorer/index.js';
import { elementKey } from '../identity.js';
import { isViewSwitch } from './scoring.js';

/** How one objective control relates to the planned steps. */
export type GoalStatus = 'satisfied-before' | 'executed' | 'excluded' | 'not-planned';

/** What the plan did about one control matched by the objective. */
export interface GoalProgress {
  /** Discovered control identity (`elementKey`). */
  key: string;
  role: string;
  name: string;
  pageUrl: string;
  /**
   * `satisfied-before` means discovery already saw the control in its final
   * state; `executed` means planned steps change it; `excluded` means the
   * viewer excluded it; `not-planned` means it stayed unplanned (for example
   * because the budget ended first).
   */
  status: GoalStatus;
  /** Planned steps that execute or complete the goal; empty unless `executed`. */
  stepIds: string[];
  /** Prerequisite controls for the goal, outermost first, with planned step ids. */
  prerequisites?: Array<{ role: string; name: string; stepId?: string }>;
}

/** One prerequisite chain activated by planned steps before its target. */
export interface PrerequisiteChain {
  pageUrl: string;
  /** The target revealed by this chain. */
  target: { role: string; name: string };
  /** Ordered prerequisite controls and the step id that activated each one. */
  steps: Array<{ role: string; name: string; stepId: string }>;
}

/** The optional diagnostic fields this module owns. */
export interface GoalDiagnosticFields {
  goals?: GoalProgress[] | undefined;
  prerequisiteChains?: PrerequisiteChain[] | undefined;
}

/** One planned step that targeted a discovered control. */
export interface PlannedAction {
  pageUrl: string;
  element: DiscoveredElement;
  stepId: string;
}

/** Input needed to describe goal progress without the planner context. */
export interface GoalProgressInput {
  controls: readonly string[];
  pages: readonly DiscoveredPage[];
  actions: readonly PlannedAction[];
  isExcluded: (key: string) => boolean;
  chains?: readonly PrerequisiteChain[];
}

/** Whether discovery already saw this control in the state a click would produce. */
export function isSatisfiedBefore(element: DiscoveredElement, page: DiscoveredPage): boolean {
  if (['checkbox', 'radio', 'switch'].includes(element.role)) {
    return element.state.checked === true;
  }
  if (element.state.expanded === true || element.state.pressed === true) return true;
  if (isViewSwitch(element) && element.state.selected === true) return true;
  const revealsView =
    element.tag === 'summary' || element.state.expanded !== undefined || isViewSwitch(element);
  if (!revealsView) return false;
  const view = (page.views ?? []).find(
    (candidate) =>
      candidate.control?.role === element.role && candidate.control.name === element.name,
  );
  return view?.active === true;
}

/** Whether any matching goal control already has its final discovered state. */
export function goalSatisfiedBefore(pages: readonly DiscoveredPage[], key: string): boolean {
  return pages.some((page) =>
    page.elements.some(
      (element) => elementKey(element) === key && isSatisfiedBefore(element, page),
    ),
  );
}

/** Prerequisite chains actually activated by a planned step before their target. */
export function describePrerequisiteChains(actions: readonly PlannedAction[]): PrerequisiteChain[] {
  const chains: PrerequisiteChain[] = [];
  actions.forEach((action, actionIndex) => {
    const chain = action.element.requiresChain ?? [];
    if (chain.length === 0) return;
    const steps: PrerequisiteChain['steps'] = [];
    const used = new Set<number>();
    for (const control of chain) {
      let matchIndex = -1;
      for (let index = actionIndex - 1; index >= 0; index -= 1) {
        if (used.has(index)) continue;
        const candidate = actions[index];
        if (
          candidate &&
          candidate.pageUrl === action.pageUrl &&
          candidate.element.role === control.role &&
          candidate.element.name === control.name
        ) {
          matchIndex = index;
          break;
        }
      }
      if (matchIndex === -1) return;
      used.add(matchIndex);
      steps.push({
        role: control.role,
        name: control.name,
        stepId: actions[matchIndex]!.stepId,
      });
    }
    chains.push({
      pageUrl: action.pageUrl,
      target: { role: action.element.role, name: action.element.name },
      steps,
    });
  });
  return chains;
}

/** Split objective controls into already satisfied, executed, excluded and unplanned. */
export function describeGoalProgress(input: GoalProgressInput): GoalProgress[] {
  const { controls, pages, actions, isExcluded } = input;
  const chains = input.chains ?? describePrerequisiteChains(actions);
  const goals: GoalProgress[] = [];
  for (const key of controls) {
    const pagesWith = pages.filter((page) =>
      page.elements.some((element) => elementKey(element) === key),
    );
    const firstPage = pagesWith[0];
    const firstElement = firstPage?.elements.find((candidate) => elementKey(candidate) === key);
    if (!firstPage || !firstElement) continue;
    const matchingActions = actions.filter((action) => elementKey(action.element) === key);
    const excluded = isExcluded(key);
    const satisfiedBefore = goalSatisfiedBefore(pages, key);
    const status: GoalStatus =
      matchingActions.length > 0
        ? 'executed'
        : excluded
          ? 'excluded'
          : satisfiedBefore
            ? 'satisfied-before'
            : 'not-planned';
    const pageUrl = matchingActions[0]?.pageUrl ?? firstPage.url;
    const progressPage = pagesWith.find((page) => page.url === pageUrl) ?? firstPage;
    const element =
      progressPage.elements.find((candidate) => elementKey(candidate) === key) ?? firstElement;
    const chain = element.requiresChain ?? [];
    const plannedChain = chains.find(
      (candidate) =>
        candidate.pageUrl === pageUrl &&
        candidate.target.role === element.role &&
        candidate.target.name === element.name,
    );
    const prerequisites = chain.map((control) => {
      const step = plannedChain?.steps.find(
        (candidate) => candidate.role === control.role && candidate.name === control.name,
      );
      return { role: control.role, name: control.name, ...(step ? { stepId: step.stepId } : {}) };
    });
    goals.push({
      key,
      role: element.role,
      name: element.name,
      pageUrl,
      status,
      stepIds: matchingActions.map((action) => action.stepId),
      ...(prerequisites.length > 0 ? { prerequisites } : {}),
    });
  }
  return goals;
}

/**
 * Remove goal and prerequisite references to steps that validation dropped
 * from the final plan. Executed goals with no surviving step become
 * `not-planned`; incomplete prerequisite chains are removed.
 */
export function pruneGoalDiagnostics(
  diagnostics: GoalDiagnosticFields,
  keptIds: ReadonlySet<string>,
): GoalDiagnosticFields {
  const goals = diagnostics.goals?.map((goal) => {
    const stepIds = goal.stepIds.filter((id) => keptIds.has(id));
    const status: GoalStatus =
      goal.status === 'executed' && stepIds.length === 0 ? 'not-planned' : goal.status;
    const prerequisites = goal.prerequisites?.map((entry) =>
      entry.stepId && !keptIds.has(entry.stepId) ? { role: entry.role, name: entry.name } : entry,
    );
    return { ...goal, status, stepIds, ...(prerequisites ? { prerequisites } : {}) };
  });
  const prerequisiteChains = diagnostics.prerequisiteChains?.flatMap((chain) => {
    const steps = chain.steps.filter((entry) => keptIds.has(entry.stepId));
    return steps.length === chain.steps.length ? [{ ...chain, steps }] : [];
  });
  // Always return both owned fields. Callers merge this over the narrative
  // diagnostics, so an explicit undefined must clear a stale chain field.
  return {
    goals: goals && goals.length > 0 ? goals : undefined,
    prerequisiteChains:
      prerequisiteChains && prerequisiteChains.length > 0 ? prerequisiteChains : undefined,
  };
}
