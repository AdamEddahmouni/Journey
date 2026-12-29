/**
 * Environment checks for the runtime the engine itself depends on. Kept in
 * core so the CLI does not need its own Playwright import.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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

export interface ChromiumCheck {
  ok: boolean;
  detail: string;
  hint: string;
  /** The browser build directory this Playwright version expects. */
  expected?: string | undefined;
  /** Other Chromium builds found in the Playwright cache (a mismatch). */
  otherInstalled?: string[] | undefined;
}

/** Whether the Playwright-managed Chromium is actually installed. */
export function checkChromium(): ChromiumCheck {
  const hint =
    'Install it with: journey doctor --fix --apply (or npx playwright install chromium; in this checkout: pnpm --filter @journey/core exec playwright install chromium)';
  try {
    const path = chromium.executablePath();
    if (existsSync(path)) return { ok: true, detail: path, hint };
    // Playwright resolves one browser revision per release. If another
    // revision is present in the same cache, say so: the fix is to install the
    // build this Playwright expects, not to download blindly.
    const versionDir = dirname(dirname(path));
    const expected = versionDir.split(/[\\/]/).pop() ?? '';
    let otherInstalled: string[] = [];
    try {
      otherInstalled = readdirSync(dirname(versionDir))
        .filter((name) => /^chromium(?:_headless_shell)?-\d+$/.test(name) && name !== expected)
        .sort();
    } catch {
      // No cache directory: the browser was never installed here.
    }
    return {
      ok: false,
      detail: path,
      hint,
      ...(expected ? { expected } : {}),
      ...(otherInstalled.length > 0 ? { otherInstalled } : {}),
    };
  } catch {
    return { ok: false, detail: 'not resolved', hint };
  }
}

/** Path to the Playwright CLI bundled with the installed Playwright package. */
export function playwrightCliPath(): string | null {
  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve('playwright/package.json');
    const cli = join(dirname(packageJson), 'cli.js');
    return existsSync(cli) ? cli : null;
  } catch {
    return null;
  }
}

export interface ChromiumInstallCommand {
  command: string;
  args: string[];
  display: string;
}

/** The exact non-elevated command that installs the Playwright Chromium build. */
export function chromiumInstallCommand(): ChromiumInstallCommand | null {
  const cli = playwrightCliPath();
  if (!cli) return null;
  return {
    command: process.execPath,
    args: [cli, 'install', 'chromium'],
    display: `${process.execPath} ${cli} install chromium`,
  };
}

export interface ChromiumInstallResult {
  ok: boolean;
  exitCode: number | null;
  command: string;
  /** Captured output (tail) when the caller requested piped output. */
  output?: string | undefined;
  error?: string | undefined;
}

/**
 * Run the Playwright Chromium install as the current user. This never
 * elevates privileges and never runs a shell: it only spawns the bundled
 * Playwright CLI with Node. Callers show the command before running it.
 */
export function installPlaywrightChromium(
  options: { stdio?: 'inherit' | 'pipe'; timeoutMs?: number } = {},
): ChromiumInstallResult {
  const plan = chromiumInstallCommand();
  if (!plan) {
    return {
      ok: false,
      exitCode: null,
      command: 'playwright install chromium',
      error:
        'The bundled Playwright CLI could not be found. Reinstall journey-demo or run: npx playwright install chromium',
    };
  }
  const stdio = options.stdio ?? 'inherit';
  const result = spawnSync(plan.command, plan.args, {
    stdio: stdio === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 300_000,
    env: { ...process.env },
  });
  const captured =
    typeof result.stdout === 'string' || typeof result.stderr === 'string'
      ? `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
      : '';
  return {
    ok: result.status === 0 && !result.error,
    exitCode: result.status,
    command: plan.display,
    ...(captured ? { output: captured.slice(-4_000) } : {}),
    ...(result.error ? { error: result.error.message } : {}),
  };
}
