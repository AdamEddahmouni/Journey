/**
 * Independent post-action outcome observation.
 *
 * Planning reports a plan-time match only. This module executes validated
 * protocol steps through the Actor, then reads the live page without trusting
 * click counts. AI never receives a browser handle.
 */

import type { JourneyStep } from '@journey/protocol';
import { SideEffectBlockedError } from '../safety/index.js';
import { Actor } from '../actor/index.js';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import { launchResolvedBrowser, resolveBrowserEngine } from '../browser-engine.js';
import type { BrowserEngineSelection } from '../browser-engine.js';
import { createRunClock } from '../capture/clock.js';
import { normalizeName } from '../identity.js';
import { createSafetyPolicy } from '../safety/index.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { assertValidPlan } from '../validation/index.js';
import {
  extractOutcomeRequirements,
  type ExtractedOutcome,
  type OutcomeIdentity,
  type PlanOutcome,
} from './index.js';

export type ExecutedOutcomeStatus =
  'not-requested' | 'achieved' | 'not-achieved' | 'blocked' | 'review';

export interface ObservedControl {
  role: string;
  name: string;
  text: string;
  hidden: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean | 'mixed';
  pressed?: boolean | 'mixed';
}

export interface ExecutedRequirement {
  clause: string;
  desiredValue: string;
  achieved: boolean;
  identity?: OutcomeIdentity;
  evidence: string;
}

export interface ExecutedOutcome {
  status: ExecutedOutcomeStatus;
  proof: 'execution' | 'none';
  executionObserved: boolean;
  planned: PlanOutcome | undefined;
  requirements: ExecutedRequirement[];
  explanation: string;
}

export interface ObserveExecutedOutcomeOptions {
  url: string;
  goal: string | undefined;
  steps: readonly JourneyStep[];
  planned?: PlanOutcome | undefined;
  headed?: boolean | undefined;
  recoveryBudgetMs?: number | undefined;
  /** Defaults to true: block state-changing requests during observation. */
  noSideEffects?: boolean | undefined;
  allowRequests?: readonly string[] | undefined;
  signal?: AbortSignal | undefined;
  browserEngine?: BrowserEngineSelection | undefined;
  bloodCdpUrl?: string | undefined;
}

const CURRENT_VALUE_LABEL = /\b(?:selected|current)\b/i;
const OUTCOME_FILLER = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'your',
  'this',
  'that',
  'then',
  'please',
]);

function outcomeToken(raw: string): string {
  return raw.length > 3 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
}

function outcomeTokens(text: string | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const raw of normalizeName(text).split(' ')) {
    if (!raw || OUTCOME_FILLER.has(raw)) continue;
    if (raw.length < 2 && !/^\d+$/.test(raw)) continue;
    seen.add(outcomeToken(raw));
  }
  return [...seen];
}

function namesContainAll(name: string | undefined, required: readonly string[]): boolean {
  if (required.length === 0) return false;
  const tokens = new Set(outcomeTokens(name));
  return required.every((term) => tokens.has(term));
}

async function snapshotLivePage(page: import('playwright').Page): Promise<ObservedControl[]> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? '').replace(/\s+/g, ' ').trim();
    const isHidden = (el: Element): boolean => {
      if ((el as HTMLElement).hidden) return true;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
      return el.getClientRects().length === 0;
    };
    const roleOf = (el: Element): string => {
      const explicit = clean(el.getAttribute('role'));
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === 'button') return 'button';
      if (tag === 'a') return 'link';
      if (tag === 'select') return 'combobox';
      if (el instanceof HTMLInputElement) {
        if (el.type === 'checkbox') return 'checkbox';
        if (el.type === 'radio') return 'radio';
        return 'textbox';
      }
      if (tag === 'p' || tag === 'div' || tag === 'span') return 'generic';
      return tag;
    };
    const nameOf = (el: Element): string =>
      clean(
        el.getAttribute('aria-label') ||
          (el instanceof HTMLInputElement ? el.labels?.[0]?.textContent : '') ||
          el.textContent,
      ).slice(0, 200);
    const nodes = Array.from(
      document.querySelectorAll('button, a[href], input, select, textarea, [role], [aria-live]'),
    ).slice(0, 200);
    return nodes.map((el) => {
      const control: ObservedControl = {
        role: roleOf(el),
        name: nameOf(el),
        text: clean(el.textContent).slice(0, 200),
        hidden: isHidden(el),
      };
      const checkedAttr = el.getAttribute('aria-checked');
      if (checkedAttr !== null)
        control.checked = checkedAttr === 'mixed' ? 'mixed' : checkedAttr === 'true';
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        control.checked = el.indeterminate ? 'mixed' : el.checked;
      }
      const selectedAttr = el.getAttribute('aria-selected');
      if (selectedAttr !== null) {
        control.selected = selectedAttr === 'mixed' ? 'mixed' : selectedAttr === 'true';
      }
      const pressedAttr = el.getAttribute('aria-pressed');
      if (pressedAttr !== null) {
        control.pressed = pressedAttr === 'mixed' ? 'mixed' : pressedAttr === 'true';
      }
      return control;
    });
  });
}

function toggleObservedOn(control: ObservedControl): boolean | undefined {
  const value = control.checked ?? control.pressed;
  if (value === 'mixed' || value === undefined) return undefined;
  return value;
}

function observeRequirement(
  requirement: ExtractedOutcome,
  controls: readonly ObservedControl[],
  pageUrl: string,
): ExecutedRequirement {
  const visible = controls.filter((control) => !control.hidden);
  if (requirement.polarity !== null) {
    const toggles = visible.filter(
      (control) =>
        namesContainAll(control.name, requirement.desiredTerms) &&
        (control.checked !== undefined || control.pressed !== undefined),
    );
    if (toggles.length !== 1) {
      return {
        clause: requirement.clause,
        desiredValue: requirement.desiredValue,
        achieved: false,
        evidence:
          toggles.length === 0
            ? `No live toggle state was observed for "${requirement.desiredValue}".`
            : `Several live toggles match "${requirement.desiredValue}"; refusing to attribute success.`,
      };
    }
    const toggle = toggles[0]!;
    const on = toggleObservedOn(toggle);
    if (on === undefined) {
      return {
        clause: requirement.clause,
        desiredValue: requirement.desiredValue,
        achieved: false,
        evidence: `Live toggle "${toggle.name}" has unknown (mixed) state; refusing to score success.`,
      };
    }
    const achieved = requirement.polarity === 'enable' ? on : !on;
    return {
      clause: requirement.clause,
      desiredValue: requirement.desiredValue,
      achieved,
      identity: { pageUrl, role: toggle.role, name: toggle.name },
      evidence: achieved
        ? `Live ${toggle.role} "${toggle.name}" is ${on ? 'on' : 'off'}, matching ${requirement.polarity}.`
        : `Live ${toggle.role} "${toggle.name}" is ${on ? 'on' : 'off'}, which does not match ${requirement.polarity}.`,
    };
  }

  const stateMatches = visible.filter((control) => {
    if (!namesContainAll(`${control.name} ${control.text}`, requirement.desiredTerms)) return false;
    if (control.role === 'status' && CURRENT_VALUE_LABEL.test(`${control.name} ${control.text}`)) {
      return true;
    }
    if (control.role === 'status' && control.text.includes(':')) return true;
    if (control.selected === true || control.checked === true || control.pressed === true) {
      return true;
    }
    return false;
  });
  const distinct = [
    ...new Map(
      stateMatches.map((control) => [`${control.role}\u0000${control.name}`, control]),
    ).values(),
  ];
  if (distinct.length === 1) {
    const match = distinct[0]!;
    return {
      clause: requirement.clause,
      desiredValue: requirement.desiredValue,
      achieved: true,
      identity: { pageUrl, role: match.role, name: match.name },
      evidence: `Live state ${match.role} "${match.name}" shows "${requirement.desiredValue}".`,
    };
  }
  if (distinct.length > 1) {
    return {
      clause: requirement.clause,
      desiredValue: requirement.desiredValue,
      achieved: false,
      evidence: `Several live controls match "${requirement.desiredValue}"; refusing to attribute success.`,
    };
  }
  return {
    clause: requirement.clause,
    desiredValue: requirement.desiredValue,
    achieved: false,
    evidence: `Live page state does not show "${requirement.desiredValue}". Completed clicks are not achievement.`,
  };
}

/**
 * Execute a validated plan and independently observe whether the live
 * application reached the requested state. Plan-time `verified` is ignored
 * as proof of execution.
 */
export async function observeExecutedOutcome(
  options: ObserveExecutedOutcomeOptions,
): Promise<ExecutedOutcome> {
  const requirements = extractOutcomeRequirements(options.goal);
  if (requirements.length === 0) {
    return {
      status: 'not-requested',
      proof: 'none',
      executionObserved: false,
      planned: options.planned,
      requirements: [],
      explanation:
        'The objective does not state an explicit change or selection outcome; observation was not scored.',
    };
  }
  if (!options.planned) {
    return {
      status: 'blocked',
      proof: 'none',
      executionObserved: false,
      planned: undefined,
      requirements: requirements.map((requirement) => ({
        clause: requirement.clause,
        desiredValue: requirement.desiredValue,
        achieved: false,
        evidence: 'Execution observation requires a plan outcome.',
      })),
      explanation: 'The plan is missing; live execution was refused.',
    };
  }
  if (options.planned.disposition === 'review') {
    return {
      status: 'review',
      proof: 'none',
      executionObserved: false,
      planned: options.planned,
      requirements: requirements.map((requirement) => ({
        clause: requirement.clause,
        desiredValue: requirement.desiredValue,
        achieved: false,
        evidence: 'The planned outcome is ambiguous; execution is not scored as success.',
      })),
      explanation: options.planned.explanation,
    };
  }
  if (options.planned.disposition !== 'success') {
    return {
      status: 'blocked',
      proof: 'none',
      executionObserved: false,
      planned: options.planned,
      requirements: requirements.map((requirement) => ({
        clause: requirement.clause,
        desiredValue: requirement.desiredValue,
        achieved: false,
        evidence: 'Execution observation requires a plan-time success disposition.',
      })),
      explanation: options.planned.explanation,
    };
  }

  assertValidPlan([...options.steps], { targetUrl: options.url });
  const policy = createSafetyPolicy(options.url);
  const noSideEffects = options.noSideEffects !== false;
  const launchedEngine = await resolveBrowserEngine({
    operation: 'preview',
    headed: options.headed === true,
    engine: options.browserEngine,
    bloodCdpUrl: options.bloodCdpUrl,
    noSideEffects,
    allowRequests: options.allowRequests,
  });
  const clock = createRunClock();
  const browser = await launchResolvedBrowser(launchedEngine, options.headed !== true);
  try {
    const context = await newJourneyContext(browser, {
      viewport: APPLICATION_VIEWPORT,
      guard: {
        approvedOrigins: policy.approvedOrigins,
        noSideEffects,
        allowRequests: options.allowRequests,
      },
    });
    const guard = requestGuardFor(context);
    const page = await context.newPage();
    const actor = new Actor(page, {
      now: clock.now,
      policy,
      recoveryBudgetMs: options.recoveryBudgetMs ?? 3_000,
      signal: guard?.signal ?? options.signal,
    });
    let executed = false;
    try {
      options.signal?.throwIfAborted();
      await actor.run([...options.steps]);
      executed = true;
      guard?.throwIfBlocked();
    } catch (error) {
      if (error instanceof SideEffectBlockedError || guard?.error()) {
        const blocked = guard?.error() ?? (error as SideEffectBlockedError);
        return {
          status: 'blocked',
          proof: 'none',
          executionObserved: executed,
          planned: options.planned,
          requirements: requirements.map((requirement) => ({
            clause: requirement.clause,
            desiredValue: requirement.desiredValue,
            achieved: false,
            evidence: blocked.message,
          })),
          explanation: `Observation stopped on side-effect guard: ${blocked.message}`,
        };
      }
      return {
        status: 'not-achieved',
        proof: 'execution',
        executionObserved: executed,
        planned: options.planned,
        requirements: requirements.map((requirement) => ({
          clause: requirement.clause,
          desiredValue: requirement.desiredValue,
          achieved: false,
          evidence: error instanceof Error ? error.message : String(error),
        })),
        explanation: `Execution failed before an independent state observation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    const observed = await snapshotLivePage(page);
    const pageUrl = page.url();
    const scored = requirements.map((requirement) =>
      observeRequirement(requirement, observed, pageUrl),
    );
    const achieved = scored.every((entry) => entry.achieved);
    return {
      status: achieved ? 'achieved' : 'not-achieved',
      proof: 'execution',
      executionObserved: true,
      planned: options.planned,
      requirements: scored,
      explanation: achieved
        ? `Independent observation matched ${scored.length} requirement(s) on the live page.`
        : `Independent observation did not confirm every requirement: ${scored
            .filter((entry) => !entry.achieved)
            .map((entry) => entry.evidence)
            .join(' | ')}`,
    };
  } finally {
    await browser.close();
  }
}
