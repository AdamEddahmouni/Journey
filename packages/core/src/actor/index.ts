/**
 * Actor - browser execution.
 *
 * Executes validated protocol steps against a Playwright-controlled browser.
 * Elements are resolved by accessible role/name, label, test ID or other
 * stable selectors - never by screen coordinates alone.
 */

import {
  describeTarget,
  effectiveHoldMs,
  type ElementTarget,
  type JourneyStep,
} from '@journey/protocol';
import type { ElementHandle, Locator, Page } from 'playwright';
import { equivalentName, normalizeName, normalizeWhitespace } from '../identity.js';
import { clamp, motionProfileForPace, type Pace } from '../motion/index.js';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  isApprovedUrl,
  isSensitiveField,
  SafetyError,
  type SafetyPolicy,
} from '../safety/index.js';
import {
  centerOf,
  type Box,
  type PointerActionEvent,
  type PointerMotion,
  type TimelineEvent,
} from '../timeline.js';
import { findVisibleLabel, inspectClickTarget } from './activation.js';
import {
  describeCandidateElements,
  selectCandidateIndexByContext,
  type ResolutionCandidate,
  type TargetContext,
} from './target-context.js';

export class ActorAbortError extends Error {
  override name = 'ActorAbortError';
}

/**
 * A click target that cannot be activated as resolved: it is disabled, hidden
 * from the user, or visually hidden with no visible label to activate. This is
 * a specific refusal with the reason, never a forced click or a bare timeout.
 */
export class HiddenControlError extends Error {
  override name = 'HiddenControlError';
}

/** Stable machine-readable code for an ambiguous target failure. */
export const AMBIGUOUS_TARGET_CODE = 'AMBIGUOUS_TARGET' as const;

/**
 * A target still matches several controls after region and context recovery.
 * The run stops at this step instead of choosing one; the error lists the
 * candidates so the author can make the target unique. The message begins
 * with "Run stopped:" because this is a terminal resolution failure, not a
 * resumable pause.
 */
export class AmbiguousTargetError extends Error {
  override name = 'AmbiguousTargetError';
  /** Stable code for machine consumers, exposed as `error.code` in CLI CI JSON. */
  readonly code = AMBIGUOUS_TARGET_CODE;
  readonly candidates: readonly string[];

  constructor(message: string, candidates: readonly string[]) {
    super(message);
    this.candidates = [...candidates];
  }
}

export interface ActorOptions {
  /** Monotonic-ish clock in milliseconds, shared with the capture. */
  now: () => number;
  policy: SafetyPolicy;
  timeoutMs?: number;
  /** Pause after each interaction so the demo reads comfortably. */
  postInteractionHoldMs?: number;
  /** Demonstration pacing; scales holds, scrolling and motion. */
  pace?: Pace | undefined;
  /** Hard length bound for one recording (default 180s, per the MVP). */
  maxDurationMs?: number | undefined;
  /** How long a target may be missing before recovery gives up (default 5s). */
  recoveryBudgetMs?: number | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
  /** Called after a step's action and origin check, before its viewing hold. */
  onStepComplete?: ((step: JourneyStep) => void) | undefined;
}

/**
 * One conservative recovery the Actor made while resolving a target. A
 * decision is only recorded when the intended identity was preserved: a
 * delayed element that appeared, a uniquely equivalent control whose
 * accessible name changed, or a same-named control chosen by the previous
 * target's region or heading context. Ambiguous substitutions are refused.
 */
export interface RecoveryDecision {
  /** The step action this recovery belongs to, e.g. "click". */
  action: string;
  reason: 'delayed' | 'equivalent-identity' | 'region-context';
  /** The target as written in the project. */
  requested: string;
  /** What actually resolved, in human-readable form. */
  recovered: string;
}

export class Actor {
  private readonly page: Page;
  private readonly options: ActorOptions;
  private readonly events: TimelineEvent[] = [];
  private readonly recoveryLog: RecoveryDecision[] = [];
  /** The step currently executing (or last attempted), for failure reporting. */
  private activeStep: { index: number; step: JourneyStep } | null = null;
  /** True once input may have reached the page for the active step. */
  private dispatchUncertain = false;
  /** Completed interactions that may have changed application state. */
  private completedInteractions = 0;
  /**
   * The last completed step that may have changed the page (click, select,
   * type). A later target that no longer resolves is reported against it
   * instead of a generic "the application may have changed".
   */
  private lastStateChange: JourneyStep | null = null;
  /** Region and heading context of the last resolved target on this page. */
  private targetContext: TargetContext | null = null;

  constructor(page: Page, options: ActorOptions) {
    this.page = page;
    this.options = options;
  }

  get recordedEvents(): readonly TimelineEvent[] {
    return this.events;
  }

  /** Conservative recovery decisions made during this run, in order. */
  get recoveries(): readonly RecoveryDecision[] {
    return this.recoveryLog;
  }

  /** The step executing when the run failed, with its zero-based index. */
  get failureStep(): { index: number; step: JourneyStep } | null {
    return this.activeStep;
  }

  /**
   * True when the failed step may already have dispatched input (navigation,
   * click, typing or selection) to the page. Repeating such a step could repeat
   * an action whose outcome is unknown, so recovery must not retry it.
   */
  get hasUncertainDispatch(): boolean {
    return this.dispatchUncertain;
  }

  /**
   * True when an earlier completed step could have changed application state
   * (click, type, select, or a navigation after the first step). Starting a
   * new recording from step 1 repeats those steps, so callers must warn the
   * user instead of treating the retry as risk-free.
   */
  get hasCompletedInteractions(): boolean {
    return this.completedInteractions > 0;
  }

  async run(steps: JourneyStep[]): Promise<void> {
    for (const [index, step] of steps.entries()) {
      this.activeStep = { index, step };
      this.dispatchUncertain = false;
      this.throwIfAborted();
      const maxDurationMs = this.options.maxDurationMs ?? 180_000;
      if (this.now() > maxDurationMs) {
        throw new Error(
          `Maximum recording duration (${Math.round(maxDurationMs / 1000)} s) exceeded.`,
        );
      }
      this.options.onProgress?.(`${step.action} (${step.id})`);

      // A scroll that cannot move is suppressed entirely: no timeline event
      // and no presentation hold for an action the viewer would not see.
      let effective = true;
      switch (step.action) {
        case 'navigate':
          await this.navigate(step.url);
          break;
        case 'click':
          await this.click(step.target, step.motion);
          break;
        case 'hover':
          await this.hover(step.target, step.motion);
          break;
        case 'scroll':
          effective = await this.scrollTo(step.target, step.offsetY ?? 0);
          break;
        case 'type':
          await this.type(step.target, step.text, step.motion);
          break;
        case 'select':
          await this.select(step.target, step.value, step.motion);
          break;
        case 'wait':
          await this.wait(step.durationMs);
          break;
        case 'focus':
          await this.focus(step.target, step.motion);
          break;
        case 'assert':
          await this.assert(step.target, step.state, step.text);
          break;
      }

      this.assertApprovedPage();
      this.options.onStepComplete?.(step);
      if (
        step.action === 'click' ||
        step.action === 'type' ||
        step.action === 'select' ||
        (step.action === 'navigate' && index > 0)
      ) {
        this.completedInteractions += 1;
      }

      // Track the step a later failure can be attributed to. A navigation
      // re-establishes the context, so the previous page's state change is
      // no longer a plausible cause.
      if (step.action === 'navigate') this.lastStateChange = null;
      else if (step.action === 'click' || step.action === 'select' || step.action === 'type') {
        this.lastStateChange = step;
      }

      if (step.action !== 'wait' && effective) {
        // A step's explicit duration overrides the default hold; otherwise
        // each action type gets its own viewing time.
        const hold =
          step.motion?.durationMs ??
          (this.options.postInteractionHoldMs !== undefined
            ? Math.max(this.options.postInteractionHoldMs, effectiveHoldMs(step, 0))
            : holdForAction(step, this.options.pace));
        await this.hold(hold);
      }
    }
  }

  private async navigate(url: string): Promise<void> {
    assertApprovedNavigation(url, this.options.policy);
    this.record({ type: 'navigate', tMs: this.now(), url });
    this.targetContext = null;
    // The navigation may start even if goto later throws (for example on a
    // load timeout), so repeating it without checking is not safe.
    this.dispatchUncertain = true;
    await this.page.goto(url, { waitUntil: 'load', timeout: this.timeout });
  }

  private async click(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const beforeUrl = this.page.url();
    const beforeView = await this.viewStateFingerprint();
    const resolved = await this.resolve(target, 'click');
    const label = await this.describe(resolved);
    assertActionAllowed(label, this.options.policy);
    const clickTarget = await this.activateTarget(resolved, label);
    try {
      await clickTarget.scrollIntoViewIfNeeded({ timeout: this.timeout });
      const event = await this.recordPointer('click', clickTarget, label, motion);
      await this.armDispatchProbe();
      // Everything before this point only resolved and measured the target;
      // from here on the input may reach the page even if the call throws.
      this.dispatchUncertain = true;
      await clickTarget.click({ timeout: this.timeout });
      await this.readDispatchProbe(event);
    } finally {
      // A label handle discovered in the page is ours to release; a plain
      // locator has nothing to dispose.
      if ('dispose' in clickTarget) await clickTarget.dispose().catch(() => {});
    }
    await this.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
    await this.settle();
    this.recordNavigation(beforeUrl);
    if (beforeView !== (await this.viewStateFingerprint())) this.targetContext = null;
  }

  /**
   * Fingerprint the visible view state so a click that opens a dialog or
   * switches a tab/disclosure clears the previous target's region and heading
   * before the next duplicate-name target is resolved.
   */
  private async viewStateFingerprint(): Promise<string> {
    return this.page
      .evaluate(() => {
        const clean = (value: string | null | undefined): string =>
          (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const dialogs = Array.from(
          document.querySelectorAll(
            'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [aria-modal="true"]:not([hidden])',
          ),
        )
          .map((el) =>
            clean(
              el.getAttribute('aria-label') ??
                el.querySelector('h1,h2,h3,h4,h5,h6')?.textContent ??
                el.textContent,
            ),
          )
          .join('|');
        const selected = Array.from(
          document.querySelectorAll(
            '[aria-selected="true"], [aria-expanded="true"], [aria-pressed="true"]',
          ),
        )
          .map((el) => clean(el.getAttribute('aria-label') ?? el.textContent))
          .join('|');
        const hidden = document.querySelectorAll('[hidden], [aria-hidden="true"]').length;
        return `${dialogs}::${selected}::${hidden}`;
      })
      .catch(() => 'unavailable');
  }

  /**
   * The element a click step should actually click.
   *
   * A visually hidden control (the sr-only checkbox pattern) is activated
   * through its visible label: a real click on something the user can see.
   * Without a visible label the step fails with HiddenControlError naming the
   * hidden-control reason instead of a generic click timeout. A disabled or
   * genuinely hidden control is always refused; Journey never forces a click.
   */
  private async activateTarget(locator: Locator, label: string): Promise<Locator | ElementHandle> {
    const inspection = await locator.evaluate(inspectClickTarget);
    if (inspection.disabled) {
      throw new HiddenControlError(
        `Refusing to click "${label}": the control is disabled, so a click could not activate it.`,
      );
    }
    if (inspection.notRendered) {
      throw new HiddenControlError(
        `Refusing to click "${label}": the control is hidden from the user (display:none, visibility:hidden or zero opacity).`,
      );
    }
    if (!inspection.visuallyHidden) return locator;

    const labelHandle = await locator.evaluateHandle(findVisibleLabel);
    const activator = labelHandle.asElement();
    if (!activator) {
      await labelHandle.dispose().catch(() => {});
      const aria = inspection.ariaHidden ? ' It is also aria-hidden.' : '';
      throw new HiddenControlError(
        `Refusing to click "${label}": the control is visually hidden (${inspection.hiddenReason}) and has no visible label or associated element to activate.${aria}`,
      );
    }
    const text = await activator
      .evaluate((el) => ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim())
      .catch(() => '');
    // The label is the user-facing description of the same action, so the
    // safety policy must see it too - activating through the label must not
    // bypass the check made on the control's own accessible name.
    try {
      assertActionAllowed(`${label} ${text}`, this.options.policy);
    } catch (error) {
      await activator.dispose().catch(() => {});
      throw error;
    }
    this.options.onProgress?.(
      `Activated hidden control ${label} through its visible label${text ? ` "${text}"` : ''}.`,
    );
    return activator;
  }

  private async hover(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target, 'hover');
    await this.recordPointer('hover', locator, await this.describe(locator), motion);
    await locator.hover({ timeout: this.timeout });
  }

  private async focus(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target, 'focus');
    await this.recordPointer('focus', locator, await this.describe(locator), motion);
    await locator.focus({ timeout: this.timeout });
  }

  private async type(target: ElementTarget, text: string, motion?: PointerMotion): Promise<void> {
    const beforeUrl = this.page.url();
    const locator = await this.prepare(target, 'type');
    const label = await this.describe(locator);
    // A CSS-targeted step can point at a field the planner never saw: the
    // runtime label is the last line of defence, exactly as for click/select.
    if (isSensitiveField(label)) {
      throw new SafetyError(`Refusing to type into the sensitive field "${label}".`);
    }
    assertActionAllowed(label, this.options.policy);
    await this.recordPointer('type', locator, label, motion);
    this.dispatchUncertain = true;
    await locator.click({ timeout: this.timeout });
    await locator.pressSequentially(text, { delay: 45, timeout: this.timeout });
    await this.settle();
    this.recordNavigation(beforeUrl);
  }

  private async select(
    target: ElementTarget,
    value: string,
    motion?: PointerMotion,
  ): Promise<void> {
    const beforeUrl = this.page.url();
    const locator = await this.prepare(target, 'select');
    const label = await this.describe(locator);
    // Choosing an option can change application state (or submit a form on
    // change), so the chosen value is part of the safety decision.
    assertActionAllowed(`${label} ${value}`, this.options.policy);
    await this.recordPointer('select', locator, label, motion);
    this.dispatchUncertain = true;
    await locator.selectOption(value, { timeout: this.timeout });
    await this.settle();
    this.recordNavigation(beforeUrl);
  }

  /**
   * Scroll the target into the upper quarter of its scroll container.
   * Returns false when there was nothing to move (already visible, no
   * scrollable area, or a nested container at its limit).
   */
  private async scrollTo(target: ElementTarget, offsetY: number): Promise<boolean> {
    const locator = await this.resolve(target, 'scroll');
    const profile = motionProfileForPace(this.options.pace ?? 'normal');

    // Measure before moving: when the target is already fully visible (or the
    // page cannot scroll further) there is nothing to animate, and recording a
    // zero-distance scroll would only waste presentation time.
    const measured = await locator.evaluate((el, offset) => {
      const findScroller = (): Element | null => {
        let candidate: Element | null = el.parentElement;
        while (candidate && candidate !== document.body && candidate !== document.documentElement) {
          const style = getComputedStyle(candidate);
          if (
            (style.overflowY === 'auto' ||
              style.overflowY === 'scroll' ||
              style.overflowY === 'overlay') &&
            candidate.scrollHeight > candidate.clientHeight + 1
          ) {
            return candidate;
          }
          candidate = candidate.parentElement;
        }
        return null;
      };

      const rect = el.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const fullyVisible = rect.top >= 0 && rect.bottom <= viewportHeight;
      const scroller = findScroller();

      if (fullyVisible) {
        return {
          skip: true,
          nested: scroller !== null,
          fromY: Math.round(scroller ? scroller.scrollTop : window.scrollY),
          toY: Math.round(scroller ? scroller.scrollTop : window.scrollY),
        };
      }

      if (scroller) {
        const containerRect = scroller.getBoundingClientRect();
        const desired =
          scroller.scrollTop +
          (rect.top - containerRect.top) -
          scroller.clientHeight * 0.25 +
          offset;
        const max = scroller.scrollHeight - scroller.clientHeight;
        const toY = Math.max(0, Math.min(desired, max));
        const fromY = scroller.scrollTop;
        return {
          skip: Math.abs(toY - fromY) < 4,
          nested: true,
          fromY: Math.round(fromY),
          toY: Math.round(toY),
        };
      }

      const desired = rect.top + window.scrollY - viewportHeight * 0.25 + offset;
      const max = document.documentElement.scrollHeight - viewportHeight;
      const toY = Math.max(0, Math.min(desired, max));
      const fromY = window.scrollY;
      return {
        skip: Math.abs(toY - fromY) < 4,
        nested: false,
        fromY: Math.round(fromY),
        toY: Math.round(toY),
      };
    }, offsetY);

    if (measured.skip) return false;

    const durationMs = Math.round(
      clamp(
        profile.scrollMinMs +
          (profile.scrollMaxMs - profile.scrollMinMs) *
            Math.min(1, Math.abs(measured.toY - measured.fromY) / 1_600),
        profile.scrollMinMs,
        profile.scrollMaxMs,
      ),
    );
    this.record({
      type: 'scroll',
      tMs: this.now(),
      fromY: measured.fromY,
      toY: measured.toY,
      durationMs,
    });

    await locator.evaluate(
      async (el, { startY, endY, duration, nested }) => {
        const scroller = nested
          ? (() => {
              let candidate: Element | null = el.parentElement;
              while (
                candidate &&
                candidate !== document.body &&
                candidate !== document.documentElement
              ) {
                const style = getComputedStyle(candidate);
                if (
                  (style.overflowY === 'auto' ||
                    style.overflowY === 'scroll' ||
                    style.overflowY === 'overlay') &&
                  candidate.scrollHeight > candidate.clientHeight + 1
                ) {
                  return candidate;
                }
                candidate = candidate.parentElement;
              }
              return null;
            })()
          : null;
        const setY = (value: number): void => {
          if (scroller) scroller.scrollTop = value;
          else window.scrollTo(0, value);
        };
        const start = performance.now();
        await new Promise<void>((resolve) => {
          let finished = false;
          const finish = (): void => {
            if (finished) return;
            finished = true;
            setY(endY);
            resolve();
          };
          // requestAnimationFrame is paused in a hidden or occluded page: the
          // animation must still end instead of hanging the whole run.
          const timer = setTimeout(finish, duration + 250);
          const tick = (now: number) => {
            if (finished) return;
            const progress = Math.min(1, (now - start) / Math.max(1, duration));
            const eased =
              progress < 0.5
                ? 4 * progress * progress * progress
                : 1 - Math.pow(-2 * progress + 2, 3) / 2;
            setY(startY + (endY - startY) * eased);
            if (progress < 1) {
              requestAnimationFrame(tick);
            } else {
              clearTimeout(timer);
              finish();
            }
          };
          requestAnimationFrame(tick);
        });
      },
      {
        startY: measured.fromY,
        endY: measured.toY,
        duration: durationMs,
        nested: measured.nested,
      },
    );
    return true;
  }

  private async wait(durationMs: number): Promise<void> {
    const bounded = Math.min(durationMs, 30_000);
    this.record({ type: 'wait', tMs: this.now(), durationMs: bounded });
    await this.hold(bounded);
  }

  private async assert(
    target: ElementTarget,
    state: 'visible' | 'hidden' | undefined,
    text: string | undefined,
  ): Promise<void> {
    // A hidden assertion is satisfied by absence: requiring the element to
    // exist first would make "this is gone" impossible to state.
    const locator =
      state === 'hidden' ? await this.stableLocator(target) : await this.resolve(target, 'assert');
    const expected = state ?? 'visible';
    try {
      await locator.waitFor({ state: expected, timeout: this.timeout });
    } catch {
      throw new Error(
        `Assertion failed: ${describeTarget(target)} was not ${expected} within ${this.timeout} ms.`,
      );
    }
    if (text !== undefined) {
      // A hidden element may be absent entirely; then "hidden" is satisfied
      // and there is no text left to contradict. A present element still has
      // to match, with a clear assertion message instead of a raw timeout.
      const content = await locator.textContent({ timeout: 2_000 }).catch(() => null);
      if (content !== null && !content.includes(text)) {
        // Never copy page text into the error: failure diagnostics are stored
        // in the manifest and shown in Studio, and page content can contain
        // private account data.
        throw new Error(
          `Assertion failed: expected "${text}" in ${describeTarget(target)}, but the page text did not match.`,
        );
      }
    }
  }

  /** Resolve, bring on screen and return a locator ready for interaction. */
  private async prepare(target: ElementTarget, action: string): Promise<Locator> {
    const locator = await this.resolve(target, action);
    await locator.scrollIntoViewIfNeeded({ timeout: this.timeout });
    return locator;
  }

  /**
   * Resolve a target with bounded, conservative recovery.
   *
   * The intended identity is always preserved. Resolution first prefers an
   * exact accessible name so a substring sibling cannot steal the action, then
   * waits a bounded time for a delayed application. Only when the original
   * target is still missing does it consider one uniquely equivalent control
   * (same role, near-identical accessible name); an ambiguous match fails
   * explicitly instead of guessing. Every recovery is recorded and reported.
   */
  private async resolve(target: ElementTarget, action = 'resolve'): Promise<Locator> {
    const base = await this.stableLocator(target);
    const deadline = Date.now() + (this.options.recoveryBudgetMs ?? 5_000);
    let count = await base.count().catch(() => 0);
    const initiallyMissing = count === 0;
    while (count === 0 && Date.now() < deadline) {
      this.throwIfAborted();
      await this.page.waitForTimeout(200);
      count = await base.count().catch(() => 0);
    }
    if (count === 1) {
      if (initiallyMissing) {
        this.noteRecovery({
          action,
          reason: 'delayed',
          requested: describeTarget(target),
          recovered: describeTarget(target),
        });
      }
      await this.rememberContext(base);
      return base;
    }
    if (count > 1) return this.resolveAmbiguous(target, base, count, action);

    const recovered = await this.recoverEquivalent(target, action);
    if (recovered) return recovered;

    throw new Error(
      `Timeout ${Math.round(
        (this.options.recoveryBudgetMs ?? 5_000) / 1_000,
      )}s exceeded: could not resolve ${describeTarget(target)} for "${action}" and no unique equivalent control was found.${this.stateChangeHint()}`,
    );
  }

  /** Remember the resolved target's region and heading for the next target. */
  private async rememberContext(locator: Locator): Promise<void> {
    const candidates = await locator
      .evaluateAll(describeCandidateElements)
      .catch(() => [] as ResolutionCandidate[]);
    const first = candidates[0];
    this.targetContext = first ? { region: first.region, context: first.context } : null;
  }

  /**
   * More than one match: accept one only when exactly one candidate is in the
   * previous target's region or heading context. Otherwise stop and list the
   * candidates; choosing one would be a silent ambiguous substitution.
   */
  private async resolveAmbiguous(
    target: ElementTarget,
    base: Locator,
    count: number,
    action: string,
  ): Promise<Locator> {
    const metadata = await base
      .evaluateAll(describeCandidateElements)
      .catch(() => [] as ResolutionCandidate[]);
    const candidates = metadata.length === count ? metadata : [];
    const chosenIndex = selectCandidateIndexByContext(candidates, this.targetContext);
    if (chosenIndex !== null) {
      const candidate = candidates[chosenIndex];
      const choice = base.nth(chosenIndex);
      if (candidate && (await choice.count().catch(() => 0)) === 1) {
        this.noteRecovery({
          action,
          reason: 'region-context',
          requested: describeTarget(target),
          recovered: `${describeTarget(target)} in ${this.describeLocation(candidate)}`,
        });
        this.targetContext = { region: candidate.region, context: candidate.context };
        return choice;
      }
    }
    const described = candidates
      .slice(0, 5)
      .map((candidate, index) => this.describeCandidate(candidate, index));
    const candidateText = described.length > 0 ? described.join('; ') : `${count} matched controls`;
    throw new AmbiguousTargetError(
      `Run stopped: ambiguous target ${describeTarget(target)} resolved to ${count} elements (${candidateText}); refusing to guess.${this.stateChangeHint()}`,
      described,
    );
  }

  private describeLocation(candidate: TargetContext): string {
    return [candidate.region, candidate.context].filter(Boolean).join(' / ') || 'matching region';
  }

  private describeCandidate(candidate: ResolutionCandidate, index: number): string {
    const name = candidate.name || 'unnamed control';
    const location = this.describeLocation(candidate);
    return location === 'matching region'
      ? `${name} (candidate ${index + 1})`
      : `${name} in ${location}`;
  }

  /**
   * The closing sentence of a resolution failure. When an earlier step in
   * this run changed the page, name it: a target that disappears is usually
   * planned against the state before that step, and "the application may
   * have changed" alone gives the author nothing to act on.
   */
  private stateChangeHint(): string {
    const step = this.lastStateChange;
    if (!step || !('target' in step)) {
      return ' The application may have changed; update the step target.';
    }
    return ` The page changed after [${step.id}] ${step.action} on ${describeTarget(step.target)}; the target may have been removed by it. Update the step target or run the state change after the steps that depend on the old state.`;
  }

  /**
   * Prefer an exact accessible name; fall back to the documented substring
   * matching only when no exact match exists. This keeps "Save" from
   * resolving to both "Save" and "Save draft".
   */
  private async stableLocator(target: ElementTarget): Promise<Locator> {
    const exact = this.locatorFor(target, true);
    const exactCount = await exact.count().catch(() => 0);
    if (exactCount >= 1) return exact;
    return this.locatorFor(target, false);
  }

  private locatorFor(target: ElementTarget, exact: boolean): Locator {
    const page = this.page;
    switch (target.strategy) {
      case 'role':
        return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
          name: target.name,
          exact,
        });
      case 'label':
        return page.getByLabel(target.name, { exact });
      case 'heading':
        return page.getByRole('heading', { name: target.name, exact });
      case 'testId':
        return page.getByTestId(target.value);
      case 'text':
        return page.getByText(target.text, { exact });
      case 'css':
        return page.locator(target.selector);
    }
  }

  /**
   * A changed accessible name may still identify the same control: the same
   * role or label with a near-identical normalized name. Accept one unique
   * equivalent, or one selected by the previous target's region/context when
   * several are equivalent. Never guess between remaining candidates.
   */
  private async recoverEquivalent(target: ElementTarget, action: string): Promise<Locator | null> {
    if (target.strategy !== 'role' && target.strategy !== 'label') return null;
    const pool =
      target.strategy === 'role'
        ? this.page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
            name: /[\s\S]+/,
          })
        : this.page.getByLabel(/[\s\S]+/);
    const metadata = (
      await pool.evaluateAll(describeCandidateElements).catch(() => [] as ResolutionCandidate[])
    ).slice(0, 200);
    const wanted = normalizeName(target.name);
    const equivalents = metadata
      .map((candidate, index) => ({ candidate, index }))
      .filter(
        ({ candidate }) =>
          candidate.name.length > 0 && equivalentName(wanted, normalizeName(candidate.name)),
      );
    if (equivalents.length === 0) return null;
    const chosenIndex = selectCandidateIndexByContext(
      equivalents.map(({ candidate }) => candidate),
      this.targetContext,
    );
    if (equivalents.length > 1 && chosenIndex === null) {
      const described = equivalents
        .slice(0, 5)
        .map(({ candidate, index }) => this.describeCandidate(candidate, index));
      throw new AmbiguousTargetError(
        `Run stopped: ambiguous target for ${describeTarget(target)}; it is missing and ${equivalents.length} controls are equivalent (${described.join('; ')}); refusing to guess.${this.stateChangeHint()}`,
        described,
      );
    }
    const selected = equivalents[chosenIndex ?? 0];
    if (!selected) return null;
    const candidate = pool.nth(selected.index);
    if ((await candidate.count().catch(() => 0)) !== 1) return null;
    this.noteRecovery({
      action,
      reason: equivalents.length > 1 ? 'region-context' : 'equivalent-identity',
      requested: describeTarget(target),
      recovered: this.describeCandidate(selected.candidate, selected.index),
    });
    this.targetContext = {
      region: selected.candidate.region,
      context: selected.candidate.context,
    };
    return candidate;
  }

  private noteRecovery(decision: RecoveryDecision): void {
    this.recoveryLog.push(decision);
    this.options.onProgress?.(
      `Recovered ${decision.requested} (${decision.reason}) -> ${decision.recovered}`,
    );
  }

  private async describe(locator: Locator): Promise<string> {
    const first = locator.first();
    const [text, ariaLabel, snapshot] = await Promise.all([
      first.innerText({ timeout: 1_500 }).catch(() => ''),
      first.getAttribute('aria-label', { timeout: 1_500 }).catch(() => null),
      first.ariaSnapshot({ timeout: 1_500 }).catch(() => ''),
    ]);
    // The accessible name is what a role/name locator resolves and what a
    // <label for> association produces; innerText alone misses a form field's
    // label, which would let an innocuous CSS selector reach a sensitive field.
    const accessibleName =
      snapshot.match(/^\s*-\s*[^\n"]*"((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\\"/g, '"') ?? '';
    const parts = [ariaLabel ?? '', accessibleName, text]
      .map((part) => normalizeWhitespace(part))
      .filter((part) => part.length > 0);
    return [...new Set(parts)].join(' ') || '(unlabeled element)';
  }

  private async recordPointer(
    type: 'click' | 'hover' | 'type' | 'select' | 'focus',
    target: Locator | ElementHandle,
    label: string,
    motion?: PointerMotion,
  ): Promise<PointerActionEvent> {
    const box: Box | null = await target.boundingBox();
    const point = box ? centerOf(box) : { x: 0, y: 0 };
    // The safety policy checked the full label; the timeline keeps a short one.
    const event: PointerActionEvent = {
      type,
      tMs: this.now(),
      x: point.x,
      y: point.y,
      box,
      label: label.slice(0, 200),
    };
    if (motion) event.motion = motion;
    this.record(event);
    return event;
  }

  /**
   * Observe when and where the browser actually delivers the next trusted
   * click. `tMs` and the box centre are recorded before Playwright's
   * actionability checks and input dispatch, a gap measured at tens to
   * hundreds of milliseconds during which the element can move; the indicator
   * must mark the real input, not the earlier intent. The marker is read-only
   * and removes itself. A click that navigates discards it, in which case the
   * event keeps its recorded time and point.
   */
  private async armDispatchProbe(): Promise<void> {
    await this.page
      .evaluate(() => {
        const state = window as unknown as {
          __journeyDispatchAt?: number | null;
          __journeyDispatchPoint?: { x: number; y: number } | null;
          __journeyDispatchBox?: { x: number; y: number; width: number; height: number } | null;
        };
        state.__journeyDispatchAt = null;
        state.__journeyDispatchPoint = null;
        state.__journeyDispatchBox = null;
        const handler = (event: MouseEvent): void => {
          if (!event.isTrusted) return;
          state.__journeyDispatchAt = Date.now();
          state.__journeyDispatchPoint = { x: event.clientX, y: event.clientY };
          const target = event.target instanceof Element ? event.target : null;
          const rect = target?.getBoundingClientRect();
          if (rect) {
            state.__journeyDispatchBox = {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
            };
          }
          document.removeEventListener('click', handler, true);
        };
        document.addEventListener('click', handler, true);
      })
      .catch(() => {});
  }

  private async readDispatchProbe(event: PointerActionEvent): Promise<void> {
    const probe = await this.page
      .evaluate(() => {
        const state = window as unknown as {
          __journeyDispatchAt?: number | null;
          __journeyDispatchPoint?: { x: number; y: number } | null;
          __journeyDispatchBox?: { x: number; y: number; width: number; height: number } | null;
        };
        return {
          at: state.__journeyDispatchAt ?? null,
          point: state.__journeyDispatchPoint ?? null,
          box: state.__journeyDispatchBox ?? null,
        };
      })
      .catch(() => null);
    if (typeof probe?.at !== 'number') return;
    // The page and Node share the system clock: measure how long ago the
    // browser dispatched, then place it on the run's monotonic clock.
    const elapsed = Date.now() - probe.at;
    const atMs = this.now() - elapsed;
    if (Number.isFinite(atMs) && atMs >= event.tMs) event.dispatchedAtMs = Math.round(atMs);
    // The click landed where the browser delivered it, which can differ from
    // the centre read before the actionability wait. The box moves with it so
    // the highlight and the camera frame the same control as the ripple.
    if (probe.point && Number.isFinite(probe.point.x) && Number.isFinite(probe.point.y)) {
      event.x = probe.point.x;
      event.y = probe.point.y;
    }
    if (probe.box && probe.box.width > 0 && probe.box.height > 0) event.box = probe.box;
  }

  private record(event: TimelineEvent): void {
    // Carry the scene label so composition can place scene transitions at
    // real recorded boundaries. Steps without a scene stay unlabelled (null
    // effectively), which still starts a new group after a named scene.
    const scene = this.activeStep?.step.scene?.trim();
    if (scene) event.scene = scene;
    this.events.push(event);
  }

  /**
   * A click, type or select can navigate the page. The motion system keys
   * page-change behavior off navigate events, and the caption names the first
   * host, so a navigation that happened through an interaction is recorded
   * like an explicit navigate step.
   */
  private recordNavigation(beforeUrl: string): void {
    const after = this.page.url();
    if (!/^https?:/i.test(after)) return;
    // A hash-only change is an in-page anchor or a SPA view flag, not a page
    // change: the camera should not reset as if a new document loaded.
    const withoutHash = (value: string): string => value.split('#')[0] ?? value;
    if (withoutHash(after) === withoutHash(beforeUrl)) return;
    this.targetContext = null;
    this.record({ type: 'navigate', tMs: this.now(), url: after });
  }

  private now(): number {
    return Math.round(this.options.now());
  }

  /**
   * Defense in depth after every action. The navigation guard should have
   * prevented leaving the approved origins; if a browser path slipped through
   * anyway, stop the run instead of continuing on an unauthorized page.
   */
  private assertApprovedPage(): void {
    const url = this.page.url();
    if (!/^https?:/i.test(url)) return;
    if (!isApprovedUrl(url, this.options.policy.approvedOrigins)) {
      throw new SafetyError(`The browser left the approved origins: "${url}".`);
    }
  }

  private async hold(ms: number): Promise<void> {
    if (ms <= 0) return;
    this.throwIfAborted();
    await this.page.waitForTimeout(ms);
  }

  /**
   * Wait for the DOM to go quiet after an action, bounded. This gives a
   * delayed application the time it actually needs without adding a fixed
   * cinematic delay to fast ones. A navigation destroys the context; the
   * following step re-establishes it.
   */
  private async settle(): Promise<void> {
    await this.page
      .evaluate(
        ({ quietMs, timeoutMs }) =>
          new Promise<void>((resolve) => {
            const start = performance.now();
            let lastChange = start;
            let finished = false;
            const observer = new MutationObserver(() => {
              lastChange = performance.now();
            });
            observer.observe(document, {
              subtree: true,
              childList: true,
              attributes: true,
              characterData: true,
            });
            const finish = (): void => {
              if (finished) return;
              finished = true;
              observer.disconnect();
              resolve();
            };
            // A fallback timer: requestAnimationFrame is paused in hidden
            // pages, and a recording must never hang on a minimized window.
            const timer = setTimeout(finish, timeoutMs + 50);
            const tick = (): void => {
              if (finished) return;
              const now = performance.now();
              if (now - lastChange >= quietMs || now - start >= timeoutMs) {
                clearTimeout(timer);
                finish();
              } else {
                requestAnimationFrame(tick);
              }
            };
            requestAnimationFrame(tick);
          }),
        { quietMs: Math.round(140 * (this.options.pace === 'slow' ? 1.3 : 1)), timeoutMs: 700 },
      )
      .catch(() => {});
  }

  private get timeout(): number {
    return this.options.timeoutMs ?? 10_000;
  }

  private throwIfAborted(): void {
    if (this.options.signal?.aborted) {
      throw new ActorAbortError('Run cancelled.');
    }
  }
}

/**
 * How long to leave an action's result on screen before the next step.
 * A click that changed state deserves more viewing time than a hover; typing
 * already consumed time while the text appeared.
 */
function holdForAction(step: JourneyStep, pace?: Pace): number {
  // One definition of the hold, shared with the planner's duration estimate.
  return effectiveHoldMs(step, motionProfileForPace(pace ?? 'normal').postInteractionHoldMs);
}

/** Human-readable form of a target, used in errors and recovery reports. */
export { describeTarget };
export { equivalentName, normalizeName };
