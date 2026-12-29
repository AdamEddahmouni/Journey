/**
 * Authorized browser session state.
 *
 * A Playwright storage-state file holds cookies and localStorage entries for
 * an application the user is authorized to demonstrate. Treat it as a secret:
 * it is read locally, handed to the browser context, never logged, never
 * written into a Journey project and never sent to an AI provider. Deleting
 * the file revokes Journey's local use of it, not the application's session:
 * sign out of the application (or end the session there) to invalidate the
 * credentials the file contains.
 */
import { chromium } from 'playwright';
import { registerSessionMetadata } from './session-store.js';
import { writeStorageState } from './storage-state.js';

export interface SaveSessionOptions {
  /** Show the browser; interactive sign-in requires it. */
  headed?: boolean;
  /** Called once the application is open, before waiting for the user. */
  onOpened?: (url: string) => void;
  /** Resolves when the user has finished signing in. */
  waitForUser: () => Promise<void>;
}

/**
 * Open the application, let the user sign in themselves, and save the browser
 * context's storage state. Journey never reads credentials from the user's
 * browser or system: the user types them into this dedicated context. The
 * saved file can be deleted to remove Journey's access; the application's own
 * session is revoked by signing out there.
 */
export async function saveAuthorizedSession(
  url: string,
  path: string,
  options: SaveSessionOptions,
): Promise<string> {
  const browser = await chromium.launch({ headless: options.headed !== true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    options.onOpened?.(page.url());
    await options.waitForUser();
    // Atomic replacement and owner-only creation live in one place; see
    // storage-state.ts for the platform-specific permission behaviour.
    writeStorageState(path, await context.storageState());
    // Keep non-secret metadata in a sidecar outside any project: origin,
    // creation/expiry time and counts only. Cookie values never enter it.
    try {
      registerSessionMetadata(path, { origin: new URL(url).origin });
    } catch {
      // Metadata is a convenience; a failed sidecar must not invalidate a
      // session the user just saved.
    }
    return path;
  } finally {
    await browser.close();
  }
}
