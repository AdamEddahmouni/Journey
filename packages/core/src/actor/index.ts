/**
 * Actor - browser execution.
 *
 * Executes validated protocol steps against a Playwright-controlled browser.
 * Elements are resolved by accessible role/name, label, test ID or other
 * stable selectors - never by screen coordinates alone.
 */

import type { ElementTarget, JourneyStep } from '@journey/protocol';
import type { Locator, Page } from 'playwright';
import { motionProfileForPace, type Pace } from '../motion/index.js';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  isApprovedUrl,
  SafetyError,
  type SafetyPolicy,
} from '../safety/index.js';
import { centerOf, type Box, type TimelineEvent } from '../timeline.js';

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
  onEvent?: (event: TimelineEvent) => void;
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

  async run(steps: JourneyStep[]): Promise<JourneyStep[]> {
    const completed: JourneyStep[] = [];

    for (const step of steps) {
      this.throwIfAborted();
      if (this.now() > (this.options.maxDurationMs ?? 180_000)) {
        throw new Error('Maximum recording duration (180 s) exceeded.');
      }
      this.options.onProgress?.(`${step.action} (${step.id})`);

      switch (step.action) {
        case 'navigate':
          await this.navigate(step.url);
          break;
        case 'click':
          await this.click(step.target);
          break;
        case 'hover':
          await this.hover(step.target);
          break;
        case 'scroll':
          await this.scrollTo(step.target, step.offsetY ?? 0);
          break;
        case 'type':
          await this.type(step.target, step.text);
          break;
        case 'select':
          await this.select(step.target, step.value);
          break;
        case 'wait':
          await this.wait(step.durationMs);
          break;
        case 'focus':
          await this.focus(step.target);
          break;
        case 'assert':
          await this.assert(step.target, step.state, step.text);
          break;
      }

      this.assertApprovedPage();
      completed.push(step);

      if (step.action !== 'wait') {
        await this.hold(
          this.options.postInteractionHoldMs ??
            motionProfileForPace(this.options.pace ?? 'normal').postInteractionHoldMs,
        );
      }
    }

    return completed;
  }

  private async navigate(url: string): Promise<void> {
    assertApprovedNavigation(url, this.options.policy);
    this.record({ type: 'navigate', tMs: this.now(), url });
    await this.page.goto(url, { waitUntil: 'load', timeout: this.timeout });
    await this.hold(400);
  }

  private async click(target: ElementTarget): Promise<void> {
    const locator = await this.prepare(target);
    const label = await this.describe(locator);
    assertActionAllowed(label, this.options.policy);
    this.recordPointer('click', locator, label);
    await locator.click({ timeout: this.timeout });
    await this.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
    await this.hold(300);
  }

  private async hover(target: ElementTarget): Promise<void> {
    const locator = await this.prepare(target);
    this.recordPointer('hover', locator, await this.describe(locator));
    await locator.hover({ timeout: this.timeout });
  }

  private async focus(target: ElementTarget): Promise<void> {
    const locator = await this.prepare(target);
    this.recordPointer('focus', locator, await this.describe(locator));
    await locator.focus({ timeout: this.timeout }).catch(() => {});
  }

  private async type(target: ElementTarget, text: string): Promise<void> {
    const locator = await this.prepare(target);
    this.recordPointer('type', locator, await this.describe(locator));
    await locator.click({ timeout: this.timeout });
    await locator.pressSequentially(text, { delay: 45, timeout: this.timeout });
  }

  private async select(target: ElementTarget, value: string): Promise<void> {
    const locator = await this.prepare(target);
    this.recordPointer('select', locator, await this.describe(locator));
    await locator.selectOption(value, { timeout: this.timeout });
  }

  private async scrollTo(target: ElementTarget, offsetY: number): Promise<void> {
    const locator = await this.resolve(target);
    const targetY = await locator.evaluate((el, offset) => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      // Park the target in the upper quarter of the viewport so the
      // scrolling reads clearly in the demonstration.
      const desired = top - window.innerHeight * 0.25 + offset;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      return Math.max(0, Math.min(desired, max));
    }, offsetY);
    const fromY = await this.page.evaluate(() => window.scrollY);
    const profile = motionProfileForPace(this.options.pace ?? 'normal');
    const durationMs = Math.round(
      Math.min(profile.scrollMaxMs, Math.max(profile.scrollMinMs, Math.abs(targetY - fromY) * 0.5)),
    );

    this.record({ type: 'scroll', tMs: this.now(), fromY, toY: targetY, durationMs });
    await this.page.evaluate(
      async ({ startY, endY, duration }) => {
        const start = performance.now();
        await new Promise<void>((resolve) => {
          const tick = (now: number) => {
            const progress = Math.min(1, (now - start) / duration);
            const eased =
              progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
            window.scrollTo(0, startY + (endY - startY) * eased);
            if (progress < 1) {
              requestAnimationFrame(tick);
            } else {
              resolve();
            }
          };
          requestAnimationFrame(tick);
        });
      },
      { startY: fromY, endY: targetY, duration: durationMs },
    );
    await this.hold(durationMs > 0 ? 150 : 0);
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
    return label.slice(0, 200) || '(unlabeled element)';
  }

  private async recordPointer(
    type: 'click' | 'hover' | 'type' | 'select' | 'focus',
    locator: Locator,
    label: string,
  ): Promise<void> {
    const box: Box | null = await locator.boundingBox();
    const point = box ? centerOf(box) : { x: 0, y: 0 };
    this.record({ type, tMs: this.now(), x: point.x, y: point.y, box, label });
  }

  private record(event: TimelineEvent): void {
    this.events.push(event);
    this.options.onEvent?.(event);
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

  private get timeout(): number {
    return this.options.timeoutMs ?? 10_000;
  }

  private throwIfAborted(): void {
    if (this.options.signal?.aborted) {
      throw new ActorAbortError('Run cancelled.');
    }
  }
}
