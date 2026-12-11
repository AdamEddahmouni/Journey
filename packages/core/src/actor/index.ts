/**
 * Actor - browser execution.
 *
 * Executes validated protocol steps against a Playwright-controlled browser.
 * Elements are resolved by accessible role/name, label, test ID or other
 * stable selectors - never by screen coordinates alone.
 */

import type { ElementTarget, JourneyStep } from '@journey/protocol';
import type { Locator, Page } from 'playwright';
import { clamp, motionProfileForPace, type Pace } from '../motion/index.js';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  isApprovedUrl,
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

export class ActorAbortError extends Error {
  override name = 'ActorAbortError';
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
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
}

export class Actor {
  private readonly page: Page;
  private readonly options: ActorOptions;
  private readonly events: TimelineEvent[] = [];

  constructor(page: Page, options: ActorOptions) {
    this.page = page;
    this.options = options;
  }

  get recordedEvents(): readonly TimelineEvent[] {
    return this.events;
  }

  async run(steps: JourneyStep[]): Promise<void> {
    for (const step of steps) {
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

      if (step.action !== 'wait' && effective) {
        // A step's explicit duration overrides the default hold; otherwise
        // each action type gets its own viewing time.
        const hold =
          step.motion?.durationMs ??
          this.options.postInteractionHoldMs ??
          holdForAction(step.action, this.options.pace);
        await this.hold(hold);
      }
    }
  }

  private async navigate(url: string): Promise<void> {
    assertApprovedNavigation(url, this.options.policy);
    this.record({ type: 'navigate', tMs: this.now(), url });
    await this.page.goto(url, { waitUntil: 'load', timeout: this.timeout });
  }

  private async click(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target);
    const label = await this.describe(locator);
    assertActionAllowed(label, this.options.policy);
    const event = await this.recordPointer('click', locator, label, motion);
    await this.armDispatchProbe();
    await locator.click({ timeout: this.timeout });
    await this.readDispatchProbe(event);
    await this.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
    await this.settle();
  }

  private async hover(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target);
    await this.recordPointer('hover', locator, await this.describe(locator), motion);
    await locator.hover({ timeout: this.timeout });
  }

  private async focus(target: ElementTarget, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target);
    await this.recordPointer('focus', locator, await this.describe(locator), motion);
    await locator.focus({ timeout: this.timeout });
  }

  private async type(target: ElementTarget, text: string, motion?: PointerMotion): Promise<void> {
    const locator = await this.prepare(target);
    await this.recordPointer('type', locator, await this.describe(locator), motion);
    await locator.click({ timeout: this.timeout });
    await locator.pressSequentially(text, { delay: 45, timeout: this.timeout });
    await this.settle();
  }

  private async select(
    target: ElementTarget,
    value: string,
    motion?: PointerMotion,
  ): Promise<void> {
    const locator = await this.prepare(target);
    const label = await this.describe(locator);
    // Choosing an option can change application state (or submit a form on
    // change), so the chosen value is part of the safety decision.
    assertActionAllowed(`${label} ${value}`, this.options.policy);
    await this.recordPointer('select', locator, label, motion);
    await locator.selectOption(value, { timeout: this.timeout });
    await this.settle();
  }

  /**
   * Scroll the target into the upper quarter of its scroll container.
   * Returns false when there was nothing to move (already visible, no
   * scrollable area, or a nested container at its limit).
   */
  private async scrollTo(target: ElementTarget, offsetY: number): Promise<boolean> {
    const locator = await this.resolve(target);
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
          const tick = (now: number) => {
            const progress = Math.min(1, (now - start) / Math.max(1, duration));
            const eased =
              progress < 0.5
                ? 4 * progress * progress * progress
                : 1 - Math.pow(-2 * progress + 2, 3) / 2;
            setY(startY + (endY - startY) * eased);
            if (progress < 1) {
              requestAnimationFrame(tick);
            } else {
              resolve();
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
    const locator = await this.resolve(target);
    if (state === 'hidden') {
      await locator.waitFor({ state: 'hidden', timeout: this.timeout });
    } else {
      await locator.waitFor({ state: 'visible', timeout: this.timeout });
    }
    if (text !== undefined) {
      const content = await locator.textContent({ timeout: this.timeout });
      if (!content?.includes(text)) {
        throw new Error(`Assertion failed: expected "${text}" in "${content ?? ''}".`);
      }
    }
  }

  /** Resolve, bring on screen and return a locator ready for interaction. */
  private async prepare(target: ElementTarget): Promise<Locator> {
    const locator = await this.resolve(target);
    await locator.scrollIntoViewIfNeeded({ timeout: this.timeout });
    return locator;
  }

  private async resolve(target: ElementTarget): Promise<Locator> {
    const page = this.page;
    switch (target.strategy) {
      case 'role':
        return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
          name: target.name,
        });
      case 'label':
        return page.getByLabel(target.name);
      case 'heading':
        return page.getByRole('heading', { name: target.name });
      case 'testId':
        return page.getByTestId(target.value);
      case 'text':
        return page.getByText(target.text);
      case 'css':
        return page.locator(target.selector);
    }
  }

  private async describe(locator: Locator): Promise<string> {
    const first = locator.first();
    const [text, ariaLabel] = await Promise.all([
      first.innerText({ timeout: 1_500 }).catch(() => ''),
      first.getAttribute('aria-label', { timeout: 1_500 }).catch(() => null),
    ]);
    const label = [ariaLabel, text]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return label || '(unlabeled element)';
  }

  private async recordPointer(
    type: 'click' | 'hover' | 'type' | 'select' | 'focus',
    locator: Locator,
    label: string,
    motion?: PointerMotion,
  ): Promise<PointerActionEvent> {
    const box: Box | null = await locator.boundingBox();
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
   * Observe when the browser actually delivers the next trusted click.
   * `tMs` is recorded before Playwright's actionability checks and input
   * dispatch, a gap measured at tens to hundreds of milliseconds; the
   * indicator must not claim the click happened earlier than it did. The
   * marker is read-only and removes itself. A click that navigates discards
   * it, in which case the event keeps its recorded time.
   */
  private async armDispatchProbe(): Promise<void> {
    await this.page
      .evaluate(() => {
        const state = window as unknown as { __journeyDispatchAt?: number | null };
        state.__journeyDispatchAt = null;
        const handler = (event: MouseEvent): void => {
          if (!event.isTrusted) return;
          state.__journeyDispatchAt = Date.now();
          document.removeEventListener('click', handler, true);
        };
        document.addEventListener('click', handler, true);
      })
      .catch(() => {});
  }

  private async readDispatchProbe(event: PointerActionEvent): Promise<void> {
    const dispatched = await this.page
      .evaluate(
        () =>
          (window as unknown as { __journeyDispatchAt?: number | null }).__journeyDispatchAt ??
          null,
      )
      .catch(() => null);
    if (typeof dispatched !== 'number') return;
    // The page and Node share the system clock: measure how long ago the
    // browser dispatched, then place it on the run's monotonic clock.
    const elapsed = Date.now() - dispatched;
    const atMs = this.now() - elapsed;
    if (Number.isFinite(atMs) && atMs >= event.tMs) event.dispatchedAtMs = Math.round(atMs);
  }

  private record(event: TimelineEvent): void {
    this.events.push(event);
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
function holdForAction(action: JourneyStep['action'], pace?: Pace): number {
  const base = motionProfileForPace(pace ?? 'normal').postInteractionHoldMs;
  const factor =
    action === 'click'
      ? 1.15
      : action === 'select'
        ? 1.1
        : action === 'type'
          ? 0.6
          : action === 'hover'
            ? 0.5
            : action === 'focus'
              ? 0.6
              : action === 'scroll'
                ? 0.45
                : action === 'navigate'
                  ? 0.8
                  : action === 'assert'
                    ? 0.3
                    : 1;
  return Math.round(base * factor);
}
