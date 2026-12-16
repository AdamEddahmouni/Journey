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
 * True when a `process.versions.node`-style version is on a supported line:
 * at or above the floor, and an even-numbered (LTS) major. Odd majors are
 * "Current" releases that never become LTS and are not qualified.
 */
export function supportsNodeVersion(version: string): boolean {
  const [major = 0, minor = 0] = version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  if (major % 2 !== 0) return false;
  const [minMajor = 0, minMinor = 0] = MINIMUM_NODE_VERSION.split('.').map(Number);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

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
