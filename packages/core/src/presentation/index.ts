/**
 * Live presentation - a bounded, local, step-by-step demonstration.
 *
 * The same validated project, Actor and safety policy as a recording, but
 * executed under viewer control: each step runs only when asked, and the
 * presentation can pause between steps. A browser operation is never paused
 * mid-action: a step either runs completely or does not start.
 */

import { projectSchema, type JourneyProject, type JourneyStep } from '@journey/protocol';
import type { BrowserContext, Page } from 'playwright';
import { Actor } from '../actor/index.js';
import type { RequestGuardHandle } from '../actor/containment.js';
import { createRunClock } from '../capture/clock.js';
import { createSafetyPolicy, parseRequestAllowlist } from '../safety/index.js';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import { launchJourneyBrowser, type BrowserEngineSelection } from '../browser-engine.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { assertValidProject } from '../validation/index.js';

/** What the viewer is deciding about: the step that would run next. */
export interface PresentationStepInfo {
  /** 1-based position. */
  index: number;
  total: number;
  step: JourneyStep;
  /** Scene name of this step, when the project groups it. */
  scene: string | null;
}

/** The viewer's answer at a safe boundary. */
export type PresentationDecision = 'advance' | 'pause' | 'stop';

export interface PresentationOptions {
  headed?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Opt-in no-side-effects guard: block state-changing requests and stop. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` allowlist entries for the guard. */
  allowRequests?: readonly string[] | undefined;
  storageState?: string | undefined;
  /** Browser engine (ADR 0011); presentation is Chromium-only today. */
  browserEngine?: BrowserEngineSelection | undefined;
  /** Blood CDP discovery URL when the Blood engine is selected. */
  bloodCdpUrl?: string | undefined;
  /** Hard bound for the whole presentation, shared with the Actor. */
  maxDurationMs?: number | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
  /**
   * Called before each step. `pause` asks again (the caller shows its own
   * paused state); `stop` ends the presentation without running the step.
   */
  requestAdvance: (info: PresentationStepInfo) => Promise<PresentationDecision>;
  /** Called when a step fails; the presentation ends unless it returns true. */
  onStepError?: ((info: PresentationStepInfo, error: Error) => Promise<boolean>) | undefined;
}

export interface PresentationOutcome {
  /** Every step ran successfully. */
  completed: boolean;
  /** How many steps actually ran. */
  executed: number;
  total: number;
  /** The viewer stopped it. */
  stopped: boolean;
  /** Where and why it failed, if it did. */
  failure: { index: number; message: string } | null;
}

/**
 * Run a project as a live presentation. The browser, navigation guard and
 * safety policy are exactly those of a recording; only the pacing is the
 * viewer's.
 */
export async function presentProject(
  projectInput: JourneyProject,
  options: PresentationOptions,
): Promise<PresentationOutcome> {
  const project = projectSchema.parse(projectInput);
  assertValidProject(project, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  parseRequestAllowlist(options.allowRequests ?? []);
  const policy = createSafetyPolicy(project.target.url, {
    allowConsequentialActions: options.allowConsequentialActions,
  });

  const { browser } = await launchJourneyBrowser({
    headless: options.headed !== true,
    request: {
      engine: options.browserEngine,
      bloodCdpUrl: options.bloodCdpUrl,
      operation: 'present',
      headed: options.headed,
      storageState: options.storageState,
      noSideEffects: options.noSideEffects,
      allowRequests: options.allowRequests,
    },
  });
  let context: BrowserContext | null = null;
  const outcome: PresentationOutcome = {
    completed: false,
    executed: 0,
    total: project.steps.length,
    stopped: false,
    failure: null,
  };

  try {
    context = await newJourneyContext(browser, {
      viewport: APPLICATION_VIEWPORT,
      storageState: options.storageState,
      guard: {
        approvedOrigins: policy.approvedOrigins,
        noSideEffects: options.noSideEffects,
        allowRequests: options.allowRequests,
        onBlocked: (url) =>
          options.onProgress?.(`Blocked navigation outside approved origins: ${url}`),
      },
    });
    const guard = requestGuardFor(context);
    const actorSignal =
      guard !== undefined && options.signal !== undefined
        ? AbortSignal.any([options.signal, guard.signal])
        : (guard?.signal ?? options.signal);
    const page: Page = await context.newPage();
    const clock = createRunClock();
    const actor = new Actor(page, {
      now: clock.now,
      policy,
      // A presentation is paced by a human: the recording bound does not
      // apply unless the caller sets one.
      maxDurationMs: options.maxDurationMs ?? Number.POSITIVE_INFINITY,
      signal: actorSignal,
      onProgress: options.onProgress,
    });

    for (const [offset, step] of project.steps.entries()) {
      const info: PresentationStepInfo = {
        index: offset + 1,
        total: project.steps.length,
        step,
        scene: step.scene ?? null,
      };
      let decision = await requestAdvanceWithGuard(guard, () => options.requestAdvance(info));
      while (decision === 'pause') {
        options.onProgress?.(`Paused before step ${info.index}.`);
        decision = await requestAdvanceWithGuard(guard, () => options.requestAdvance(info));
      }
      if (decision === 'stop') {
        outcome.stopped = true;
        break;
      }

      try {
        // One step at a time: the pause boundary is always between steps.
        await actor.run([step]);
        guard?.throwIfBlocked();
        outcome.executed += 1;
      } catch (cause) {
        const guardError = guard?.error();
        if (guardError !== undefined) throw guardError;
        guard?.throwIfBlocked();
        const error = cause instanceof Error ? cause : new Error(String(cause));
        outcome.failure = { index: info.index, message: error.message };
        const keepGoing = (await options.onStepError?.(info, error)) ?? false;
        if (!keepGoing) break;
      }
    }

    // A blocked request during a pause, a stop decision or the final step must
    // surface as the safety failure instead of a clean stopped presentation.
    guard?.throwIfBlocked();
    outcome.completed =
      outcome.failure === null && !outcome.stopped && outcome.executed === outcome.total;
    return outcome;
  } finally {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

/**
 * Wait for a viewer decision without ignoring a guard abort. If a blocked
 * request arrives while the viewer is deciding, the wait ends immediately and
 * the guard error is thrown.
 */
async function requestAdvanceWithGuard(
  guard: RequestGuardHandle | undefined,
  request: () => Promise<PresentationDecision>,
): Promise<PresentationDecision> {
  if (guard === undefined || !guard.enabled) return request();
  if (guard.signal.aborted) {
    guard.throwIfBlocked();
    return 'stop';
  }
  let onAbort: (() => void) | undefined;
  const blocked = new Promise<'__blocked__'>((resolve) => {
    onAbort = () => resolve('__blocked__');
    guard.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const decision = await Promise.race([request(), blocked]);
    guard.throwIfBlocked();
    return decision === '__blocked__' ? 'stop' : decision;
  } finally {
    if (onAbort !== undefined) guard.signal.removeEventListener('abort', onAbort);
  }
}
