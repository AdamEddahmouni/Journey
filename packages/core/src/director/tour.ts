/**
 * One page of the deterministic tour.
 *
 * The page tour opens useful views, shows sections and fields in document
 * order, unlocks prerequisite chains and moves to one related page. The
 * narrative planner owns the step counter and budget through `push`.
 */

import type { DiscoveredElement, DiscoveredPage } from '../explorer/index.js';
import { elementKey } from '../identity.js';
import { MULTI_PAGE_LIMIT } from './constants.js';
import { urlKey, wordOverlap } from './goal-intent.js';
import { goalSatisfiedBefore, isSatisfiedBefore } from './goal-progress.js';
import type { PlanContext, PushStep, TourOptions } from './narrative-types.js';
import { isToggle, isViewSwitch, rankCandidates, scoreCandidate } from './scoring.js';
import {
  addFieldStep,
  bestByScore,
  chooseNextPage,
  commitsState,
  controlExcluded,
  isDemonstrableField,
  isExcluded,
  meaningfulSections,
  targetFor,
  uniqueTargets,
} from './selection.js';

export function tourPage(
  context: PlanContext,
  page: DiscoveredPage,
  push: PushStep,
  options: TourOptions,
): void {
  const remaining = (): number => context.maxSteps - context.steps.length;
  if (remaining() <= 0) return;
  context.sceneMarks.push({
    pageUrl: page.url,
    title: page.title,
    reason: options.entryReason ?? '',
    startIndex: context.steps.length,
  });
  // Where this page's own steps begin, so "did this page show anything" is
  // answered per scene instead of by the whole plan.
  const sceneStartIndex = context.steps.length;

  let targets = uniqueTargets(page, new Set(), context.shown).filter(
    (element) => !isExcluded(context, element),
  );
  const activated = new Set<string>();
  const sections = meaningfulSections(page);
  // A stated objective narrows the tour to the sections that match it. With
  // no goal, or no match, the page is toured in document order as before.
  // The interpretation is the one the plan already classified, not a second
  // ad-hoc parse of the same sentence.
  const goalSectionNames = new Set(
    context.intent.category === 'overview' || context.intent.category === 'unsupported'
      ? []
      : context.intent.sections.map((text) => text.toLowerCase()),
  );
  const goalSections =
    goalSectionNames.size > 0
      ? sections.filter((heading) => goalSectionNames.has(heading.text.toLowerCase()))
      : [];
  const sectionPlan = goalSections.length > 0 ? goalSections : sections;
  const usedTargetKeys = new Set<string>();
  const usedSectionNames = new Set<string>();

  // A requested duration is a stop condition as well as a budget scale: once
  // the estimated plan reaches it, more steps would pad the demonstration.
  const reachedTarget = (): boolean =>
    options.targetDurationMs !== undefined && context.estimatedMs >= options.targetDurationMs;

  // 1. Open useful views first: an unselected tab, a collapsed disclosure or a
  //    segmented control changes what the rest of the page shows. Only a
  //    control whose purpose is revealing content counts; an arbitrary
  //    aria-controls button is not a disclosure the demonstration should click.
  const isDisclosureControl = (element: DiscoveredElement): boolean =>
    element.tag === 'summary' || element.state.expanded !== undefined || isViewSwitch(element);
  const viewOf = (element: DiscoveredElement) =>
    (page.views ?? []).find(
      (view) => view.control?.role === element.role && view.control.name === element.name,
    );
  const revealsView = (element: DiscoveredElement): boolean => {
    const view = viewOf(element);
    return isDisclosureControl(element) && view !== undefined && !view.active;
  };
  let lastTop = 0;
  let modalOpened = false;
  // Reachability model: a tab panel hides its siblings and a modal dialog
  // covers the page, while a disclosure hides nothing else. Track what is
  // open instead of assuming one exclusive view.
  const openViewIds = new Set(
    (page.views ?? []).filter((view) => view.active).map((view) => view.id),
  );
  let activeDialogId: string | null =
    (page.views ?? []).filter((view) => view.active && view.kind === 'dialog').at(-1)?.id ?? null;
  const isReachable = (element: DiscoveredElement): boolean => {
    // A modal dialog is the only surface: even page-level controls are behind it.
    if (activeDialogId !== null) return element.view === activeDialogId;
    return element.view === undefined || openViewIds.has(element.view);
  };
  type View = NonNullable<ReturnType<typeof viewOf>>;
  const openView = (view: View): void => {
    if (view.kind === 'tabpanel') {
      // Tab panels are mutually exclusive in practice.
      for (const other of page.views ?? []) {
        if (other.kind === 'tabpanel' && other.id !== view.id) openViewIds.delete(other.id);
      }
    }
    openViewIds.add(view.id);
    if (view.kind === 'dialog') activeDialogId = view.id;
  };
  const closeView = (view: View): void => {
    openViewIds.delete(view.id);
    if (activeDialogId === view.id) activeDialogId = null;
  };
  // Bounded: a short demonstration opens at most two views, a long one three.
  const maxViewOpens =
    options.targetDurationMs !== undefined && options.targetDurationMs > 15_000 ? 3 : 2;
  const perViewFieldBudget =
    options.targetDurationMs !== undefined && options.targetDurationMs > 15_000 ? 3 : 2;

  let fieldsUsed = 0;
  let sectionsUsed = 0;

  /** Show a view's own best controls while it is the visible one. */
  const tourRevealed = (view: { elements: string[] }): void => {
    const inside = new Set(view.elements);
    const fields = rankCandidates(
      targets
        .filter(
          (element) =>
            inside.has(elementKey(element)) &&
            !usedTargetKeys.has(elementKey(element)) &&
            isDemonstrableField(element),
        )
        .map((element, index, eligible) => ({
          element,
          ...scoreCandidate(element, {
            goalControls: context.intent.controls,
            index,
            total: eligible.length,
          }),
        })),
    ).slice(0, perViewFieldBudget);
    for (const { element } of fields) {
      // The page field budget is shared with the document-order pass.
      if (reachedTarget() || fieldsUsed >= options.fieldBudget) break;
      usedTargetKeys.add(elementKey(element));
      if (addFieldStep(push, element, page.url)) fieldsUsed += 1;
    }
  };

  // The objective's own order is the narrative order: the first clause is
  // what the viewer asked for first.
  const clauses = context.intent.objectives ?? [];
  const clauseRank = (name: string): number => {
    for (let index = 0; index < clauses.length; index += 1) {
      if (wordOverlap(clauses[index], name) > 0) return index;
    }
    return clauses.length;
  };
  for (let round = 0; round < maxViewOpens && remaining() > 1 && !reachedTarget(); round += 1) {
    // A view is worth opening when it holds something the objective wants, is
    // itself named by the objective, is the only content there is, or the
    // requested length still needs material. Otherwise it is a detour: an
    // off-objective menu of archive checkboxes between the viewer and the form.
    const hasDirectFields = targets.some(
      (element) => isReachable(element) && isDemonstrableField(element),
    );
    const wantsExploration =
      context.intent.category === 'overview' || context.intent.category === 'unsupported';
    const wantsLength = options.targetDurationMs !== undefined && options.targetDurationMs > 15_000;
    const worthOpening = (element: DiscoveredElement): boolean => {
      const inside = new Set(viewOf(element)?.elements ?? []);
      const goalInside = context.intent.controls.some((key) => inside.has(key));
      const namedByGoal = context.intent.controls.includes(elementKey(element));
      return goalInside || namedByGoal || wantsExploration || wantsLength || !hasDirectFields;
    };
    const candidates = targets.filter(
      (element) =>
        isReachable(element) &&
        !usedTargetKeys.has(elementKey(element)) &&
        worthOpening(element) &&
        (isViewSwitch(element) || revealsView(element)) &&
        !isSatisfiedBefore(element, page),
    );
    if (candidates.length === 0) break;
    // A control that reveals more of the objective is worth more than one
    // that merely matches it, and earlier clauses come first.
    const ranked = rankCandidates(
      candidates.map((element) => {
        const inside = new Set(viewOf(element)?.elements ?? []);
        const goalInside = context.intent.controls.filter((key) => inside.has(key)).length;
        return {
          element,
          rank: clauseRank(element.name),
          score:
            scoreCandidate(element, { goalControls: context.intent.controls }).score +
            2 * goalInside,
        };
      }),
    );
    const choice = ranked[0]!.element;
    usedTargetKeys.add(elementKey(choice));
    if (
      !push({ action: 'click', target: targetFor(choice) }, { pageUrl: page.url, element: choice })
    )
      break;
    lastTop = choice.top;
    // The switch may reveal a view whose controls were previously excluded.
    activated.add(elementKey({ role: choice.role, name: choice.name }));
    const view = viewOf(choice);
    if (view) openView(view);
    targets = uniqueTargets(page, activated, context.shown).filter(
      (element) => isReachable(element) && !isExcluded(context, element),
    );
    if (view) tourRevealed(view);
    if (view?.kind === 'dialog') {
      // A modal dialog covers the page: only its own controls are reachable.
      // Demonstrate inside it, then dismiss it with its own safe control so
      // the tour can continue; without one, the page ends here.
      const dismiss = page.elements.find(
        (element) =>
          element.targetable &&
          !element.sensitive &&
          element.view === view.id &&
          /^(cancel|close|dismiss)$/i.test(element.name),
      );
      if (!dismiss || remaining() <= 1 || reachedTarget()) {
        modalOpened = true;
        break;
      }
      usedTargetKeys.add(elementKey(dismiss));
      if (
        !push(
          { action: 'click', target: targetFor(dismiss) },
          { pageUrl: page.url, element: dismiss },
        )
      ) {
        modalOpened = true;
        break;
      }
      // The dialog is dismissed: the view under it is reachable again.
      closeView(view);
      targets = uniqueTargets(page, activated, context.shown).filter(
        (element) => isReachable(element) && !isExcluded(context, element),
      );
    }
  }

  // Only what is reachable in the final visible view can still be toured.
  targets = targets.filter(isReachable);

  // When the goal names specific controls, show those instead of every field.
  const goalControls =
    context.intent.controls.length > 0
      ? targets.filter((element) => context.intent.controls.includes(elementKey(element)))
      : [];
  const fieldTargets = goalControls.length > 0 ? goalControls : targets;

  // 2. Content and controls in document order, so the tour always moves down
  //    the page instead of jumping between distant regions.
  interface Moment {
    top: number;
    kind: 'section' | 'field';
    element?: DiscoveredElement;
    heading?: string;
  }
  const moments: Moment[] = [];
  for (const heading of sectionPlan.slice(0, options.sectionBudget)) {
    if (usedSectionNames.has(heading.text)) continue;
    moments.push({ top: heading.top, kind: 'section', heading: heading.text });
  }
  // With more demonstrable fields than the budget, keep the highest-value ones;
  // document order still sequences them so the tour moves down the page.
  const selectedFieldKeys = new Set(
    rankCandidates(
      fieldTargets
        .filter(
          (element) => !usedTargetKeys.has(elementKey(element)) && isDemonstrableField(element),
        )
        .map((element, index, eligible) => ({
          element,
          ...scoreCandidate(element, {
            goalControls: context.intent.controls,
            index,
            total: eligible.length,
          }),
        })),
    )
      .slice(0, options.fieldBudget)
      .map((entry) => elementKey(entry.element)),
  );
  for (const element of fieldTargets) {
    if (usedTargetKeys.has(elementKey(element))) continue;
    if (!isDemonstrableField(element)) continue;
    if (!selectedFieldKeys.has(elementKey(element))) continue;
    moments.push({ top: element.top, kind: 'field', element });
  }
  moments.sort((a, b) => a.top - b.top || a.kind.localeCompare(b.kind));

  // A field that commits state (a select, a checkbox/radio/switch, a search
  // box) can change what the rest of the page shows. Every moment above was
  // read from the state before it, so they are shown first and the committing
  // fields run last.
  const closesScene = (moment: Moment): boolean =>
    moment.kind === 'field' && moment.element !== undefined && commitsState(moment.element);
  const ordered = [
    ...moments.filter((moment) => !closesScene(moment)),
    ...moments.filter(closesScene),
  ];

  let sceneClosed = false;
  for (const moment of ordered) {
    if (remaining() <= 0 || reachedTarget()) return;
    if (moment.kind === 'section') {
      const heading = moment.heading;
      if (!heading || usedSectionNames.has(heading)) continue;
      usedSectionNames.add(heading);
      sectionsUsed += 1;
      if (push({ action: 'scroll', target: { strategy: 'heading', name: heading } })) {
        lastTop = moment.top;
      }
      continue;
    }
    const element = moment.element;
    if (!element || fieldsUsed >= options.fieldBudget) continue;
    usedTargetKeys.add(elementKey(element));
    if (addFieldStep(push, element, page.url)) {
      fieldsUsed += 1;
      lastTop = element.top;
      if (commitsState(element)) sceneClosed = true;
    }
  }

  // A modal dialog ends the page: everything behind it is unreachable.
  if (modalOpened) return;

  // 3. A state change ends the scene: the snapshot this tour was planned from
  //    no longer describes the page, so nothing else on it is a trustworthy
  //    target. Continue on the next page by navigating to it directly - even
  //    the link that led there may have been removed by the change.
  if (sceneClosed) {
    if (!options.allowNavigation || remaining() <= 0) return;
    const next = chooseNextPage(context, page, activated, lastTop, isReachable);
    if (!next) return;
    context.visited.add(next.page.url);
    if (!push({ action: 'navigate', url: next.page.url })) return;
    tourPage(context, next.page, push, {
      allowNavigation: false,
      sectionBudget: 1,
      fieldBudget: 1,
    });
    return;
  }

  // 4. Unlock one target behind a chain of collapsed prerequisites: activate
  //    each missing control in order, then demonstrate what it hid. Bounded by
  //    the remaining budget and only for safe, targetable controls.
  const blocked = page.elements.filter((element) => {
    if (!element.targetable || element.sensitive) return false;
    if (isExcluded(context, element)) return false;
    if (usedTargetKeys.has(elementKey(element)) || context.shown.has(elementKey(element)))
      return false;
    const chain = element.requiresChain ?? [];
    return (
      chain.length > 1 &&
      chain.some((control) => !activated.has(elementKey(control))) &&
      (isDemonstrableField(element) || isToggle(element))
    );
  });
  const unlocked = reachedTarget() ? undefined : bestByScore(blocked, context.intent.controls);
  if (unlocked && unlocked.requiresChain) {
    const missing = unlocked.requiresChain.filter((control) => !activated.has(elementKey(control)));
    if (missing.length > 0 && remaining() > missing.length + 1) {
      let opened = true;
      for (const control of missing) {
        // A prerequisite must itself be on screen now, or its click is a no-op
        // on a control the viewer cannot see.
        const mapped = page.elements.find(
          (element) =>
            element.role === control.role &&
            element.name === control.name &&
            element.targetable &&
            !element.sensitive &&
            !isExcluded(context, element) &&
            isReachable(element),
        );
        if (
          !mapped ||
          !push(
            { action: 'click', target: targetFor(mapped) },
            { pageUrl: page.url, element: mapped },
          )
        ) {
          opened = false;
          break;
        }
        activated.add(elementKey(control));
        usedTargetKeys.add(elementKey(mapped));
        const openedView = (page.views ?? []).find(
          (view) => view.control?.role === control.role && view.control.name === control.name,
        );
        if (openedView) openView(openedView);
      }
      // The target is only demonstrated if it is really on screen after the
      // chain was opened.
      if (opened && isReachable(unlocked)) {
        usedTargetKeys.add(elementKey(unlocked));
        if (isToggle(unlocked))
          push(
            { action: 'click', target: targetFor(unlocked) },
            { pageUrl: page.url, element: unlocked },
          );
        else addFieldStep(push, unlocked, page.url);
      }
      // Opening a modal here ends the page like any other modal.
      if (activeDialogId !== null) return;
    }
  }

  // 4. A disclosure/toggle as the finale: it may open a menu or dialog, so
  //    nothing is planned after it on this page.
  const toggle = bestByScore(
    targets.filter(
      (element) =>
        !usedTargetKeys.has(elementKey(element)) &&
        isToggle(element) &&
        !isSatisfiedBefore(element, page),
    ),
    context.intent.controls,
  );
  if (toggle && remaining() > 1 && fieldsUsed === 0 && sectionsUsed === 0 && !reachedTarget()) {
    usedTargetKeys.add(elementKey(toggle));
    push({ action: 'click', target: targetFor(toggle) }, { pageUrl: page.url, element: toggle });
    return;
  }

  // 5. Move to one related page and show its best feature briefly - unless
  //    this is the page the objective points at and it still has objective
  //    controls left to demonstrate, in which case leaving would abandon it.
  const goalPage = context.intent.pages[0];
  const onGoalPage = goalPage !== undefined && urlKey(goalPage) === urlKey(page.url);
  const unusedGoalControls = page.elements.filter(
    (element) =>
      context.intent.controls.includes(elementKey(element)) &&
      !isExcluded(context, element) &&
      !usedTargetKeys.has(elementKey(element)) &&
      !context.shown.has(elementKey(element)) &&
      // Staying on the page only makes sense for something that can still be
      // shown: a reachable field, toggle or view switch.
      isReachable(element) &&
      (isDemonstrableField(element) || isToggle(element) || revealsView(element)),
  );
  const staysForGoal =
    onGoalPage &&
    unusedGoalControls.length > 0 &&
    context.intent.category !== 'overview' &&
    context.intent.category !== 'unsupported';
  // Once a supported objective's controls are all demonstrated, already
  // satisfied or excluded by the viewer, more pages would pad the narrative
  // instead of advancing it.
  const goalComplete =
    (context.intent.category === 'feature' || context.intent.category === 'workflow') &&
    context.intent.controls.length > 0 &&
    context.intent.controls.every(
      (key) =>
        context.shown.has(key) ||
        controlExcluded(context, key) ||
        goalSatisfiedBefore(context.discovery.pages, key),
    );
  // An unmatched objective is a search, not a grand tour: once this page has
  // shown what it has, only follow a link whose own words speak to the
  // objective. Wandering through unrelated pages would pad the demonstration
  // with content nobody asked for and make "nothing matched" less honest.
  const orientationSearch = context.intent.category === 'unsupported';
  const pageShowedSomething = context.steps.length > sceneStartIndex;
  const speaksToObjective = (link: DiscoveredElement, target: DiscoveredPage): boolean =>
    wordOverlap(context.goal, link.name) > 0 || wordOverlap(context.goal, target.title) > 0;
  if (options.allowNavigation && remaining() > 1 && !staysForGoal && !goalComplete) {
    const next = chooseNextPage(context, page, activated, lastTop, isReachable);
    context.decisions.push({
      fromPage: page.url,
      chosen: next ? { pageUrl: next.page.url, score: next.score, reason: next.reason } : null,
      considered: next?.considered ?? [],
    });
    if (
      next &&
      orientationSearch &&
      pageShowedSomething &&
      !speaksToObjective(next.link, next.page)
    ) {
      // Recorded through `decisions` above; the tour simply ends here.
    } else if (next) {
      // If the only relevant link is far above the current position, glide
      // back to the top first: an instant jump would read as a glitch.
      if (next.link.top < lastTop - page.viewport.height * 0.75) {
        const topHeading = page.headingDetails.find(
          (heading) =>
            heading.level === 1 &&
            page.headingDetails.filter((candidate) => candidate.text === heading.text).length === 1,
        );
        if (topHeading) {
          push({ action: 'scroll', target: { strategy: 'heading', name: topHeading.text } });
        }
      }

      context.visited.add(next.page.url);
      push(
        { action: 'click', target: targetFor(next.link) },
        { pageUrl: page.url, element: next.link },
      );
      tourPage(context, next.page, push, {
        // Keep moving through the application while the narrative budget
        // allows: the opening page, one related page and one more.
        allowNavigation: context.visited.size < MULTI_PAGE_LIMIT,
        sectionBudget: 1,
        fieldBudget: 1,
        targetDurationMs: options.targetDurationMs,
        entryReason: next.reason,
      });
      return;
    }
  }

  // A page reached by following a link should still register when it has
  // nothing tour-able: confirm its main heading instead of ending silently on
  // an unseen page.
  const scene = context.sceneMarks[context.sceneMarks.length - 1];
  if (options.entryReason && scene && context.steps.length === scene.startIndex) {
    const anchor = page.headingDetails.find(
      (heading) => heading.level === 1 && heading.override !== true,
    );
    if (anchor) {
      push({
        action: 'assert',
        target: { strategy: 'heading', name: anchor.text },
        state: 'visible',
      });
    }
  }
}
