/**
 * Environment checks for the runtime the engine itself depends on. Kept in
 * core so the CLI does not need its own Playwright import.
 */

import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

/**
 * The Node.js floor. pnpm 11.9 itself requires 22.13, and ESLint 10 requires
 * 22.13 on the 22 line; every other dependency accepts 22.12 or older.
 */
export const MINIMUM_NODE_VERSION = '22.13';

/**
 * The explicitly qualified Node.js lines, identical to the `engines.node`
 * range in every manifest. A new LTS line is added only after it is qualified.
 */
export const SUPPORTED_NODE_RANGE = '^22.13.0 || ^24.0.0 || ^26.0.0';

/**
 * True when a `process.versions.node`-style version is on one of the
 * qualified lines: 22.13+, 24.x or 26.x. Odd-numbered Current lines and
 * unqualified future majors are refused.
 */
export function supportsNodeVersion(version: string): boolean {
  const [major = 0, minor = 0] = version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  if (major === 22) return minor >= 13;
  return major === 24 || major === 26;
}

/** Whether the Playwright-managed Chromium is actually installed. */
export function checkChromium(): { ok: boolean; detail: string; hint: string } {
  const hint =
    'Run: npx playwright install chromium (in this checkout: pnpm --filter @journey/core exec playwright install chromium)';
  try {
    const path = chromium.executablePath();
    return { ok: existsSync(path), detail: path, hint };
  } catch {
    return { ok: false, detail: 'not resolved', hint };
  }
}
