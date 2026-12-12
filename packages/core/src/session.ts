/**
 * Authorized browser session state.
 *
 * A Playwright storage-state file holds cookies and localStorage entries for
 * an application the user is authorized to demonstrate. Treat it as a secret:
 * it is read locally, handed to the browser context, never logged, never
 * written into a Journey project and never sent to an AI provider. Deleting
 * the file revokes the session.
 */
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { chromium } from 'playwright';

/** A session file is small JSON; a larger file is not a storage state. */
export const MAX_STORAGE_STATE_BYTES = 1024 * 1024;

/**
 * Validate a storage-state file before Playwright reads it, so a wrong path or
 * an unrelated JSON file fails with a clear message instead of a browser error.
 * Returns the path unchanged for `browser.newContext({ storageState })`.
 */
export function validateStorageState(path: string): string {
  let stats;
  try {
    stats = statSync(path);
  } catch {
    throw new Error(`Session file "${path}" does not exist.`);
  }
  if (!stats.isFile()) throw new Error(`Session path "${path}" is not a file.`);
  if (stats.size > MAX_STORAGE_STATE_BYTES) {
    throw new Error(`Session file "${path}" is too large to be a storage state.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`Session file "${path}" is not valid JSON.`);
  }
  const shape = parsed as { cookies?: unknown; origins?: unknown } | null;
  if (!shape || !Array.isArray(shape.cookies) || !Array.isArray(shape.origins)) {
    // Never echo the contents: they may include a token.
    throw new Error(
      `Session file "${path}" is not a Playwright storage state (expected cookies and origins arrays).`,
    );
  }
  return path;
}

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
 * browser or system: the user types them into this dedicated context, and the
 * saved file can be deleted to revoke access.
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
    mkdirSync(dirname(path), { recursive: true });
    await context.storageState({ path });
    // The file grants access like a password: on POSIX keep it owner-only.
    // Windows inherits the user profile's ACL, which is already user-scoped.
    if (process.platform !== 'win32') chmodSync(path, 0o600);
    return path;
  } finally {
    await browser.close();
  }
}
