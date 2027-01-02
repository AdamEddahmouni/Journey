/**
 * The one browser context every automated Journey path uses.
 *
 * Recording, preview, presentation and discovery must all agree on the
 * safety-relevant context options: downloads are disabled and service workers
 * are blocked, so the navigation guard stays authoritative and a
 * demonstration cannot silently pull files onto disk. Keeping them here means
 * a new caller cannot forget one. The interactive session sign-in is
 * deliberately not part of this: it is a user-driven browser, not an
 * automated demonstration.
 *
 * The same boundary installs the request guards (navigation containment and
 * the opt-in no-side-effects guard) on a context's single Playwright route
 * chain, so no caller can register a competing handler.
 */

import type { Browser, BrowserContext } from 'playwright';
import {
  installRequestGuards,
  type RequestGuardHandle,
  type RequestGuardOptions,
} from './actor/containment.js';
import { validateStorageState } from './storage-state.js';

export interface JourneyContextOptions {
  viewport: { width: number; height: number };
  /** Capture renders at 2x; preview and presentation use the browser default. */
  deviceScaleFactor?: number | undefined;
  /** Authorized session state file; validated before Playwright reads it. */
  storageState?: string | undefined;
  /** Browser locale (for example "fr-FR") for localized recordings. */
  locale?: string | undefined;
  /** Emulate a mobile viewport and touch input for device presets. */
  isMobile?: boolean | undefined;
  hasTouch?: boolean | undefined;
  /**
   * Safety guards installed on the context's route chain. Automated paths pass
   * approved origins plus the optional no-side-effects and allowlist settings.
   */
  guard?: RequestGuardOptions | undefined;
}

/** Options shared by every automated context, exposed for tests. */
export const JOURNEY_CONTEXT_OPTIONS = {
  acceptDownloads: false,
  serviceWorkers: 'block',
} as const;

const guardHandles = new WeakMap<BrowserContext, RequestGuardHandle>();

/**
 * Create a fresh, isolated context: no persistent profile, no downloads and
 * no service workers. Storage state is added only when the caller explicitly
 * passes a session file. When `guard` is given, the composed request guard is
 * installed before the context is returned.
 */
export async function newJourneyContext(
  browser: Browser,
  options: JourneyContextOptions,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: options.viewport,
    ...(options.deviceScaleFactor === undefined
      ? {}
      : { deviceScaleFactor: options.deviceScaleFactor }),
    ...JOURNEY_CONTEXT_OPTIONS,
    ...(options.storageState ? { storageState: validateStorageState(options.storageState) } : {}),
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    ...(options.isMobile === undefined ? {} : { isMobile: options.isMobile }),
    ...(options.hasTouch === undefined ? {} : { hasTouch: options.hasTouch }),
  });
  if (options.guard !== undefined) {
    try {
      const handle = await installRequestGuards(context, options.guard);
      guardHandles.set(context, handle);
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }
  return context;
}

/** The request guard handle installed for an automated context, if any. */
export function requestGuardFor(context: BrowserContext): RequestGuardHandle | undefined {
  return guardHandles.get(context);
}
