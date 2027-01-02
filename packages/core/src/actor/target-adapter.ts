/**
 * Browser family behind the universal `TargetAdapter` contract (ADR 0011).
 *
 * This wrapper delegates live browser contract calls to the existing
 * Playwright Actor. It adds no second browser engine and leaves the Actor fast
 * path (`Actor.run` for preview, record and presentation) unchanged. Every
 * delegated step is validated by the protocol schema, and Actor keeps origin
 * containment, safety policy and recovery decisions. The adapter never
 * classifies risk, decides policy or widens a closed browser action.
 */

import { stepSchema, type JourneyStep } from '@journey/protocol';
import { chromium, type Browser, type Page } from 'playwright';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import { createRunClock } from '../capture/clock.js';
import type { SafetyPolicy } from '../safety/index.js';
import {
  unsupportedTargetOperation,
  type TargetAdapter,
  type TargetAdapterOperation,
  type TargetCallOptions,
  type TargetCapabilities,
  type TargetCaptureResult,
  type TargetDiscoveryResult,
  type TargetObservationResult,
  type TargetPlatform,
  type TargetResult,
  type TargetVerificationResult,
} from '../target/index.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import type { RequestGuardHandle } from './containment.js';
import { Actor, ActorAbortError, type ActorOptions } from './index.js';

/** One validated browser step for the `interact` contract operation. */
export type BrowserTargetAction = JourneyStep;

/** One bounded literal condition for the browser `synchronize` operation. */
export type BrowserSynchronizeCondition = Extract<JourneyStep, { action: 'assert' | 'wait' }>;

/** One read-only browser assertion for the `verifyState` operation. */
export type BrowserAssertion = Extract<JourneyStep, { action: 'assert' }>;

/**
 * Contract operations the browser family supports. The wrapper drives the
 * Actor's validated browser step set; the other operations fail closed with a
 * typed `unsupported` result because the Actor has no bounded discovery,
 * redacted observation or capture API in this contract.
 */
export const BROWSER_ADAPTER_OPERATIONS = [
  'capabilities',
  'launchOrAttach',
  'interact',
  'synchronize',
  'verifyState',
  'reset',
  'cleanup',
] as const satisfies readonly TargetAdapterOperation[];

/**
 * Attach to a browser that is already running through its Chrome DevTools
 * Protocol endpoint. The adapter opens a new guarded context and page inside
 * that browser; it never takes over existing tabs or closes the user's browser.
 */
export interface BrowserTargetAttach {
  /** CDP endpoint of a running Chromium browser, for example `http://127.0.0.1:9222`. */
  cdpEndpoint: string;
}

/**
 * Browser target binding. `url` is the declared starting URL used by `reset`.
 * Launch opens a blank page: plans and contract callers navigate explicitly
 * through an `interact` navigate step, so origin containment always runs on
 * that navigation. With `attach`, the adapter connects to a running browser
 * instead of launching a new one.
 */
export interface BrowserTargetBinding {
  /** Approved http(s) starting URL for `reset`. */
  url: string;
  /** Show a browser window when launching. Defaults to headless; ignored with `attach`. */
  headed?: boolean;
  /** Attach to a running browser instead of launching a new one. */
  attach?: BrowserTargetAttach;
}

/** Options the adapter passes to a browser session opener. */
export interface BrowserSessionOpenOptions {
  policy: SafetyPolicy;
  storageState?: string;
  noSideEffects?: boolean;
  allowRequests?: readonly string[];
  onProgress?: (message: string) => void;
}

/** One live browser page owned by or attached to the adapter. */
export interface BrowserActorSession {
  /** Playwright page driven by the Actor. */
  page: Page;
  /** Request guard installed on the session context, when present. */
  guard?: RequestGuardHandle;
  /** Release owned browser resources; always called by `cleanup`. */
  close(): Promise<void>;
}

/** Starts or attaches a browser session for one approved binding. */
export type BrowserSessionOpener = (
  target: BrowserTargetBinding,
  options: BrowserSessionOpenOptions,
) => Promise<BrowserActorSession>;

/** Browser family behind the `TargetAdapter` contract. */
export type BrowserAdapter = TargetAdapter<
  BrowserTargetAction,
  BrowserTargetBinding,
  BrowserSynchronizeCondition,
  BrowserAssertion
>;

export interface BrowserTargetAdapterOptions {
  /** Safety policy Actor uses for origin containment and action checks. */
  policy: SafetyPolicy;
  /** Session opener. Defaults to a new Playwright Chromium session with guards. */
  openSession?: BrowserSessionOpener;
  /** Actor behavior options forwarded to every delegated call. */
  actor?: Pick<
    ActorOptions,
    'pace' | 'timeoutMs' | 'maxDurationMs' | 'postInteractionHoldMs' | 'recoveryBudgetMs'
  >;
  /** Clock for Actor timeline records; defaults to a fresh run clock per call. */
  now?: () => number;
  /** Launch options for the default Playwright session. */
  storageState?: string;
  noSideEffects?: boolean;
  allowRequests?: readonly string[];
  /** Progress messages from Actor; never page content. */
  onProgress?: (message: string) => void;
  /**
   * Host platform override for capability checks and tests. Defaults to
   * `process.platform`; an unsupported platform reports only capabilities and
   * cleanup, and the live operations fail closed as unsupported.
   */
  platform?: NodeJS.Platform;
}

const MAX_DETAIL_CHARS = 400;
const LAUNCH_STEP_ID = 'browser-launch';
const RESET_STEP_ID = 'browser-reset';

type RunStepResult = { ok: true } | { ok: false; detail: string; error?: unknown };

function targetPlatformFor(platform: NodeJS.Platform): TargetPlatform | undefined {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  if (platform === 'linux') return 'linux';
  return undefined;
}

function boundedDetail(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.trim();
  if (message.length === 0) return fallback;
  return message.length <= MAX_DETAIL_CHARS
    ? message
    : `${message.slice(0, MAX_DETAIL_CHARS - 1)}…`;
}

/**
 * Actor reports a failed assertion as either an explicit "Assertion failed:"
 * message or a missing-target timeout for the `assert` action. Both mean the
 * read-only check ran and did not match. Other failures stay failures.
 */
function isAssertionMismatch(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.message.startsWith('Assertion failed:')) return true;
  return error.message.startsWith('Timeout ') && error.message.includes(' for "assert"');
}

/**
 * Open a guarded browser session on an already launched browser. The returned
 * session owns closing the context and the browser. Exported so callers and
 * tests can use a pre-launched browser without starting a second one.
 */
export async function createGuardedBrowserSession(
  browser: Browser,
  options: BrowserSessionOpenOptions,
): Promise<BrowserActorSession> {
  let context: Awaited<ReturnType<Browser['newContext']>> | undefined;
  try {
    context = await newJourneyContext(browser, {
      viewport: APPLICATION_VIEWPORT,
      ...(options.storageState === undefined ? {} : { storageState: options.storageState }),
      guard: {
        approvedOrigins: options.policy.approvedOrigins,
        ...(options.noSideEffects === undefined ? {} : { noSideEffects: options.noSideEffects }),
        ...(options.allowRequests === undefined ? {} : { allowRequests: options.allowRequests }),
        onBlocked: (url) =>
          options.onProgress?.(`Blocked navigation outside approved origins: ${url}`),
      },
    });
    const guard = requestGuardFor(context);
    const page = await context.newPage();
    return {
      page,
      ...(guard === undefined ? {} : { guard }),
      close: async () => {
        await context?.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  } catch (error) {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
    throw error;
  }
}

/**
 * Validate a browser attach descriptor. The endpoint must be a plain http(s) or
 * ws(s) URL without credentials, query or fragment, inside a bounded length
 * and with no control characters, so secrets never enter a binding or report.
 */
export function browserAttachEndpoint(attach: unknown): string | undefined {
  if (typeof attach !== 'object' || attach === null || Array.isArray(attach)) return undefined;
  const keys = Object.keys(attach);
  if (keys.length !== 1 || keys[0] !== 'cdpEndpoint') return undefined;
  const endpoint = (attach as { cdpEndpoint?: unknown }).cdpEndpoint;
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 500) {
    return undefined;
  }
  if (/[\s\p{Cc}]/u.test(endpoint)) return undefined;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return undefined;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return undefined;
  }
  return endpoint;
}

/**
 * Default browser session opener. Without `attach` it launches Chromium
 * headless unless the binding asks for a headed window. With `attach` it
 * connects to the running browser at the binding's CDP endpoint and opens a
 * new guarded context and blank page there; cleanup closes that context and
 * disconnects, leaving the user's browser running. Launch does not navigate;
 * `interact` navigate steps do.
 */
export async function openPlaywrightBrowserSession(
  target: BrowserTargetBinding,
  options: BrowserSessionOpenOptions,
): Promise<BrowserActorSession> {
  if (target.attach !== undefined) {
    const endpoint = browserAttachEndpoint(target.attach);
    if (endpoint === undefined) throw new Error('The browser attach endpoint is invalid.');
    const browser = await chromium.connectOverCDP(endpoint);
    return createGuardedBrowserSession(browser, options);
  }
  const browser = await chromium.launch({ headless: target.headed !== true });
  return createGuardedBrowserSession(browser, options);
}

/**
 * Browser adapter behind `TargetAdapter`. It wraps the Playwright Actor for
 * live contract calls without changing the Actor fast path. `interact`,
 * `synchronize`, `verifyState` and `reset` delegate validated steps to a fresh
 * Actor on the attached page, with the call signal and request-guard signal
 * combined. A fresh Actor per call keeps per-call cancellation on Actor's
 * existing signal option and leaves Actor unchanged; recovery context and the
 * duration bound apply to one contract call. `launchOrAttach` launches one new
 * session or, with `attach`, connects to a running browser (an injected opener
 * can attach too); `cleanup` closes it and is idempotent. `discover`, `observe`
 * and `capture` fail closed with a typed `unsupported` result.
 */
export class BrowserTargetAdapter implements BrowserAdapter {
  private readonly policy: SafetyPolicy;
  private readonly openSession: BrowserSessionOpener;
  private readonly actorOptions: Pick<
    ActorOptions,
    'pace' | 'timeoutMs' | 'maxDurationMs' | 'postInteractionHoldMs' | 'recoveryBudgetMs'
  >;
  private readonly now: (() => number) | undefined;
  private readonly storageState: string | undefined;
  private readonly noSideEffects: boolean | undefined;
  private readonly allowRequests: readonly string[] | undefined;
  private readonly onProgress: ((message: string) => void) | undefined;
  private readonly platform: TargetPlatform | undefined;
  private session: BrowserActorSession | undefined;
  private startUrl: string | undefined;
  private cleanedUp = false;
  private launching = false;
  private closePromise: Promise<void> | undefined;

  constructor(options: BrowserTargetAdapterOptions) {
    this.policy = options.policy;
    this.openSession = options.openSession ?? openPlaywrightBrowserSession;
    this.actorOptions = options.actor ?? {};
    this.now = options.now;
    this.storageState = options.storageState;
    this.noSideEffects = options.noSideEffects;
    this.allowRequests = options.allowRequests;
    this.onProgress = options.onProgress;
    this.platform = targetPlatformFor(options.platform ?? process.platform);
  }

  /** True while a launched session is attached and not cleaned up. */
  get attached(): boolean {
    return this.session !== undefined;
  }

  capabilities(): TargetCapabilities {
    return {
      family: 'browser',
      platform: this.platform ?? 'unsupported',
      operations:
        this.platform === undefined
          ? (['capabilities', 'cleanup'] as const)
          : [...BROWSER_ADAPTER_OPERATIONS],
    };
  }

  async discover(): Promise<TargetDiscoveryResult> {
    return unsupportedTargetOperation('discover');
  }

  async launchOrAttach(
    target: BrowserTargetBinding,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('launchOrAttach');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp) return { ok: false, detail: 'The browser target was cleaned up.' };
    if (this.session !== undefined || this.launching) {
      return { ok: false, detail: 'The browser target is already attached.' };
    }
    if (
      typeof target !== 'object' ||
      target === null ||
      typeof target.url !== 'string' ||
      (target.headed !== undefined && typeof target.headed !== 'boolean')
    ) {
      return { ok: false, detail: 'The browser target binding is invalid.' };
    }
    if (target.attach !== undefined && browserAttachEndpoint(target.attach) === undefined) {
      return { ok: false, detail: 'The browser attach endpoint is invalid.' };
    }
    const checked = stepSchema.safeParse({
      id: LAUNCH_STEP_ID,
      action: 'navigate',
      url: target.url,
    });
    if (!checked.success || checked.data.action !== 'navigate') {
      return { ok: false, detail: 'The browser target URL is invalid.' };
    }
    let bindingOrigin: string | undefined;
    try {
      bindingOrigin = new URL(checked.data.url).origin;
    } catch {
      bindingOrigin = undefined;
    }
    if (bindingOrigin === undefined || !this.policy.approvedOrigins.has(bindingOrigin)) {
      return { ok: false, detail: 'The browser target URL is outside the approved origins.' };
    }
    const openOptions: BrowserSessionOpenOptions = {
      policy: this.policy,
      ...(this.storageState === undefined ? {} : { storageState: this.storageState }),
      ...(this.noSideEffects === undefined ? {} : { noSideEffects: this.noSideEffects }),
      ...(this.allowRequests === undefined ? {} : { allowRequests: this.allowRequests }),
      ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
    };
    this.launching = true;
    let session: BrowserActorSession;
    try {
      session = await this.openSession(target, openOptions);
    } catch {
      return { ok: false, detail: 'The browser could not be started.' };
    } finally {
      this.launching = false;
    }
    if (this.cleanedUp) {
      await session.close().catch(() => {});
      return { ok: false, detail: 'The browser target was cleaned up.' };
    }
    if (options.signal?.aborted) {
      await session.close().catch(() => {});
      return { ok: false, detail: 'Cancelled before dispatch.' };
    }
    this.session = session;
    this.startUrl = checked.data.url;
    return { ok: true };
  }

  async observe(): Promise<TargetObservationResult> {
    return unsupportedTargetOperation('observe');
  }

  async interact(
    action: BrowserTargetAction,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('interact');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || this.session === undefined) {
      return { ok: false, detail: 'The browser target is not attached.' };
    }
    const parsed = stepSchema.safeParse(action);
    if (!parsed.success) return { ok: false, detail: 'The browser action is invalid.' };
    const result = await this.runStep(parsed.data, options, 'The browser action failed.');
    return result.ok ? { ok: true } : { ok: false, detail: result.detail };
  }

  async capture(): Promise<TargetCaptureResult> {
    return unsupportedTargetOperation('capture');
  }

  async synchronize(
    condition: BrowserSynchronizeCondition,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('synchronize');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || this.session === undefined) {
      return { ok: false, detail: 'The browser target is not attached.' };
    }
    const parsed = stepSchema.safeParse(condition);
    if (!parsed.success || (parsed.data.action !== 'assert' && parsed.data.action !== 'wait')) {
      return { ok: false, detail: 'The browser wait condition is invalid.' };
    }
    const result = await this.runStep(parsed.data, options, 'The browser wait failed.');
    return result.ok ? { ok: true } : { ok: false, detail: result.detail };
  }

  async verifyState(
    assertion: BrowserAssertion,
    options: TargetCallOptions = {},
  ): Promise<TargetVerificationResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('verifyState');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || this.session === undefined) {
      return { ok: false, detail: 'The browser target is not attached.' };
    }
    const parsed = stepSchema.safeParse(assertion);
    if (!parsed.success || parsed.data.action !== 'assert') {
      return { ok: false, detail: 'The browser assertion is invalid.' };
    }
    const result = await this.runStep(parsed.data, options, 'The browser assertion failed.');
    if (result.ok) return { ok: true, verified: true };
    if (isAssertionMismatch(result.error)) {
      return { ok: true, verified: false, detail: result.detail };
    }
    return { ok: false, detail: result.detail };
  }

  async reset(options: TargetCallOptions = {}): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('reset');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || this.session === undefined) {
      return { ok: false, detail: 'The browser target is not attached.' };
    }
    if (this.startUrl === undefined) {
      return { ok: false, detail: 'The browser target has no starting URL.' };
    }
    const parsed = stepSchema.safeParse({
      id: RESET_STEP_ID,
      action: 'navigate',
      url: this.startUrl,
    });
    if (!parsed.success || parsed.data.action !== 'navigate') {
      return { ok: false, detail: 'The browser target URL is invalid.' };
    }
    const result = await this.runStep(parsed.data, options, 'The browser reset failed.');
    return result.ok ? { ok: true } : { ok: false, detail: result.detail };
  }

  async cleanup(): Promise<void> {
    this.cleanedUp = true;
    if (this.closePromise !== undefined) return this.closePromise;
    const session = this.session;
    this.session = undefined;
    this.startUrl = undefined;
    if (session !== undefined) {
      this.closePromise = Promise.resolve().then(() => session.close());
      return this.closePromise;
    }
  }

  /**
   * Run one validated step through the Actor and return a bounded outcome.
   * A fresh Actor gets the call signal combined with any request-guard signal;
   * Actor keeps all policy, origin and recovery behavior. A closed page is an
   * operation failure, never an assertion mismatch or a success.
   */
  private async runStep(
    step: JourneyStep,
    callOptions: TargetCallOptions,
    fallback: string,
  ): Promise<RunStepResult> {
    const session = this.session;
    if (session === undefined) return { ok: false, detail: 'The browser target is not attached.' };
    if (session.page.isClosed()) {
      return { ok: false, detail: 'The browser page is closed.' };
    }
    const guardError = session.guard?.error();
    if (guardError !== undefined) {
      return { ok: false, detail: boundedDetail(guardError, fallback), error: guardError };
    }
    const signals: AbortSignal[] = [];
    if (callOptions.signal !== undefined) signals.push(callOptions.signal);
    if (session.guard !== undefined) signals.push(session.guard.signal);
    const signal =
      signals.length > 1 ? AbortSignal.any(signals) : signals.length === 1 ? signals[0] : undefined;
    try {
      const actor = new Actor(session.page, {
        ...this.actorOptions,
        now: this.now ?? createRunClock().now,
        policy: this.policy,
        ...(signal === undefined ? {} : { signal }),
        ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
      });
      await actor.run([step]);
      if (session.page.isClosed()) {
        return { ok: false, detail: 'The browser page is closed.' };
      }
      session.guard?.throwIfBlocked();
      return { ok: true };
    } catch (error) {
      const postGuardError = session.guard?.error();
      if (postGuardError !== undefined) {
        return {
          ok: false,
          detail: boundedDetail(postGuardError, fallback),
          error: postGuardError,
        };
      }
      if (session.page.isClosed()) {
        return { ok: false, detail: 'The browser page is closed.' };
      }
      if (callOptions.signal?.aborted || error instanceof ActorAbortError) {
        return { ok: false, detail: 'The browser action was cancelled.', error };
      }
      return { ok: false, detail: boundedDetail(error, fallback), error };
    }
  }
}
