/**
 * Environment checks for the runtime the engine itself depends on. Kept in
 * core so the CLI does not need its own Playwright import.
 */

import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

/** Whether the Playwright-managed Chromium is actually installed. */
export function checkChromium(): { ok: boolean; detail: string; hint: string } {
  const hint = 'Run: pnpm --filter @journey/core exec playwright install chromium';
  try {
    const path = chromium.executablePath();
    return { ok: existsSync(path), detail: path, hint };
  } catch {
    return { ok: false, detail: 'not resolved', hint };
  }
}
