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
 */

import type { Browser, BrowserContext } from 'playwright';
import { validateStorageState } from './storage-state.js';

export interface JourneyContextOptions {
  viewport: { width: number; height: number };
  /** Capture renders at 2x; preview and presentation use the browser default. */
  deviceScaleFactor?: number | undefined;
  /** Authorized session state file; validated before Playwright reads it. */
  storageState?: string | undefined;
}

/** Options shared by every automated context, exposed for tests. */
export const JOURNEY_CONTEXT_OPTIONS = {
  acceptDownloads: false,
  serviceWorkers: 'block',
} as const;

/**
 * Create a fresh, isolated context: no persistent profile, no downloads and
 * no service workers. Storage state is added only when the caller explicitly
 * passes a session file.
 */
export async function newJourneyContext(
  browser: Browser,
  options: JourneyContextOptions,
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: options.viewport,
    ...(options.deviceScaleFactor === undefined
      ? {}
      : { deviceScaleFactor: options.deviceScaleFactor }),
    ...JOURNEY_CONTEXT_OPTIONS,
    ...(options.storageState ? { storageState: validateStorageState(options.storageState) } : {}),
  });
}
