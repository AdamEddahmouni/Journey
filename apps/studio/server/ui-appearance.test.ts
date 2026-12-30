import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

/**
 * Browser-level qualification of the Studio appearance system: theme switch,
 * local persistence, OS response, no wrong-theme flash, contrast and reflow.
 * Skipped until the UI is built (`pnpm build`), like the other UI suites.
 */
const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));

const failedStep = { index: 1, id: 'step-002', action: 'click', target: 'button "Save"' };
const failureCases = {
  'retryable-run': {
    code: 'TARGET_NOT_FOUND',
    stage: 'capture',
    message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
    retryable: true,
    dispatchUncertain: false,
    ambiguous: false,
    priorInteractions: false,
    step: failedStep,
  },
  'blocked-run': {
    code: 'AMBIGUOUS_TARGET',
    stage: 'capture',
    message:
      'Run stopped: ambiguous target button "Save" resolved to 2 elements; refusing to guess.',
    retryable: false,
    dispatchUncertain: false,
    ambiguous: true,
    priorInteractions: false,
    step: failedStep,
    candidates: ['Save in form: Billing', 'Save in form: Profile'],
  },
  'replayed-run': {
    code: 'TARGET_NOT_FOUND',
    stage: 'capture',
    message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
    retryable: false,
    dispatchUncertain: false,
    ambiguous: false,
    priorInteractions: true,
    step: failedStep,
  },
  'renew-permission-run': {
    code: 'TARGET_NOT_FOUND',
    stage: 'capture',
    message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
    retryable: false,
    dispatchUncertain: false,
    ambiguous: false,
    priorInteractions: true,
    step: failedStep,
  },
  'retry-permission-run': {
    code: 'TARGET_NOT_FOUND',
    stage: 'capture',
    message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
    retryable: true,
    dispatchUncertain: false,
    ambiguous: false,
    priorInteractions: false,
    step: failedStep,
  },
};

const permissionRecording = {
  schemaVersion: 1,
  theme: 'light',
  pace: 'fast',
  headed: false,
  viewport: { width: 1_280, height: 720 },
  deviceScaleFactor: 1.5,
  guard: { noSideEffects: true },
  output: { skipExport: true, format: 'mp4' },
  sensitivePermissions: {
    allowConsequentialActions: true,
    allowRequests: true,
    storageState: true,
  },
};

function seedFailedRun(runsDir: string, id: keyof typeof failureCases): void {
  const runDir = join(runsDir, id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-12-30T00:00:00.000Z',
      status: 'failed',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 0,
      viewport: { width: 1_920, height: 1_080 },
      failureStage: 'capture',
      error: 'failed',
      ...(id === 'renew-permission-run' || id === 'retry-permission-run'
        ? { recording: permissionRecording }
        : {}),
      failure: failureCases[id],
    }),
  );
}

type Rgb = [number, number, number];

function parseColor(value: string): { rgb: Rgb; alpha: number } {
  const hex = value.trim().match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    const digits = hex[1]!;
    const expanded =
      digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
    const channel = (offset: number) => parseInt(expanded.slice(offset, offset + 2), 16);
    return {
      rgb: [channel(0), channel(2), channel(4)],
      alpha: expanded.length === 8 ? channel(6) / 255 : 1,
    };
  }
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) throw new Error(`Unsupported color: ${value}`);
  const parts = match[1]!
    .split(/[, /]+/)
    .filter(Boolean)
    .map(Number);
  return {
    rgb: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0],
    alpha: parts[3] ?? 1,
  };
}

function composite(foreground: ReturnType<typeof parseColor>, background: Rgb): Rgb {
  return foreground.rgb.map((channel, index) =>
    Math.round(channel * foreground.alpha + background[index]! * (1 - foreground.alpha)),
  ) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: Rgb, background: Rgb): number {
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

describe.skipIf(!hasUi)('Studio appearance', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let baseUrl: string;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-appearance-'));
    app = await createStudioServer({
      port: 0,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  async function open(
    options: { colorScheme?: 'light' | 'dark'; storage?: Record<string, string> } = {},
  ): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: options.colorScheme ?? 'dark',
    });
    if (options.storage) {
      await context.addInitScript((entries) => {
        try {
          for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        } catch {
          // A blocked storage test does not use this path.
        }
      }, options.storage);
    }
    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.getByRole('group', { name: 'Appearance' }).waitFor();
    return { context, page };
  }

  const themeOf = (page: Page) =>
    page.evaluate(() => ({
      attribute: document.documentElement.dataset.theme,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      stored: localStorage.getItem('journey.studio.theme'),
    }));

  async function tokens(page: Page): Promise<Record<string, string>> {
    return page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const names = [
        '--canvas',
        '--surface',
        '--sunken',
        '--input',
        '--text',
        '--text-strong',
        '--text-secondary',
        '--text-muted',
        '--accent',
        '--accent-ink',
        '--danger',
        '--danger-soft',
        '--warning',
        '--warning-soft',
        '--success',
        '--info',
      ];
      return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]));
    });
  }

  it('defaults to System and follows the operating system appearance live', async () => {
    const { context, page } = await open({ colorScheme: 'light' });
    try {
      expect((await themeOf(page)).attribute).toBe('light');
      await expect
        .poll(() => page.getByRole('button', { name: 'System' }).getAttribute('aria-pressed'))
        .toBe('true');

      await page.emulateMedia({ colorScheme: 'dark' });
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('dark');
      expect((await themeOf(page)).colorScheme).toBe('dark');

      await page.emulateMedia({ colorScheme: 'light' });
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('light');
    } finally {
      await context.close();
    }
  });

  it('switches theme from the control and persists the choice across reload', async () => {
    const { context, page } = await open({ colorScheme: 'light' });
    try {
      await page.getByRole('button', { name: 'Dark' }).click();
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('dark');
      expect((await themeOf(page)).stored).toBe('dark');
      expect(await page.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe(
        'true',
      );

      // An explicit choice does not move when the operating system changes.
      await page.emulateMedia({ colorScheme: 'light' });
      expect((await themeOf(page)).attribute).toBe('dark');

      await page.reload();
      await page.getByRole('group', { name: 'Appearance' }).waitFor();
      expect((await themeOf(page)).attribute).toBe('dark');
      expect(await page.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe(
        'true',
      );

      await page.getByRole('button', { name: 'Light' }).click();
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('light');
      await page.reload();
      await page.getByRole('group', { name: 'Appearance' }).waitFor();
      expect((await themeOf(page)).attribute).toBe('light');
      expect((await themeOf(page)).stored).toBe('light');

      await page.getByRole('button', { name: 'System' }).click();
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('light');
      expect((await themeOf(page)).stored).toBe('system');
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect.poll(async () => (await themeOf(page)).attribute).toBe('dark');
    } finally {
      await context.close();
    }
  });

  it('applies the stored theme before the app script runs, so nothing flashes', async () => {
    for (const [stored, expected, background] of [
      ['light', 'light', 'rgb(246, 247, 249)'],
      ['dark', 'dark', 'rgb(10, 10, 10)'],
    ] as const) {
      const context = await browser.newContext({
        colorScheme: expected === 'dark' ? 'light' : 'dark',
      });
      await context.addInitScript((value) => {
        try {
          localStorage.setItem('journey.studio.theme', value);
        } catch {
          // Unreachable on the served origin.
        }
      }, stored);
      const page = await context.newPage();
      try {
        // Block the React bundle: only the inline boot script and CSS can run.
        await page.route('**/assets/*.js', (route) => route.abort());
        await page.goto(baseUrl);
        const state = await page.evaluate(() => ({
          attribute: document.documentElement.dataset.theme,
          colorScheme: document.documentElement.style.colorScheme,
          bodyBackground: getComputedStyle(document.body).backgroundColor,
          meta: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
        }));
        expect(state.attribute).toBe(expected);
        expect(state.colorScheme).toBe(expected);
        expect(state.bodyBackground).toBe(background);
        expect(state.meta).toBe(expected === 'dark' ? '#0a0a0a' : '#f6f7f9');
      } finally {
        await context.close();
      }
    }
  });

  it('meets WCAG AA contrast for text tokens in both themes', async () => {
    const { context, page } = await open({ colorScheme: 'dark' });
    try {
      const failures: string[] = [];
      for (const choice of ['Light', 'Dark'] as const) {
        await page.getByRole('button', { name: choice }).click();
        await expect.poll(async () => (await themeOf(page)).attribute).toBe(choice.toLowerCase());
        const values = await tokens(page);
        const color = (name: string) => parseColor(values[name] ?? '');
        const solid = (name: string): Rgb => composite(color(name), [255, 255, 255]);
        const surface = solid('--surface');
        const canvas = solid('--canvas');
        const soft = (name: string, base: Rgb): Rgb => composite(color(name), base);
        const pairs: Array<[string, Rgb, Rgb]> = [
          ['ink on canvas', solid('--text'), canvas],
          ['ink on surface', solid('--text'), surface],
          ['strong on surface', solid('--text-strong'), surface],
          ['secondary on surface', solid('--text-secondary'), surface],
          ['secondary on sunken', solid('--text-secondary'), solid('--sunken')],
          ['muted on canvas', solid('--text-muted'), canvas],
          ['muted on surface', solid('--text-muted'), surface],
          ['muted on sunken', solid('--text-muted'), solid('--sunken')],
          ['muted on input', solid('--text-muted'), solid('--input')],
          ['accent ink on accent', solid('--accent-ink'), solid('--accent')],
          ['danger on danger soft', solid('--danger'), soft('--danger-soft', surface)],
          ['ink on danger soft', solid('--text'), soft('--danger-soft', surface)],
          ['secondary on danger soft', solid('--text-secondary'), soft('--danger-soft', surface)],
          ['muted on danger soft', solid('--text-muted'), soft('--danger-soft', surface)],
          ['warning on danger soft', solid('--warning'), soft('--danger-soft', surface)],
          ['warning on warning soft', solid('--warning'), soft('--warning-soft', surface)],
          ['success on surface', solid('--success'), surface],
          ['info on surface', solid('--info'), surface],
        ];
        for (const [label, foreground, background] of pairs) {
          const ratio = contrast(foreground, background);
          if (ratio < 4.5) {
            failures.push(`${choice}: ${label} is ${ratio.toFixed(2)}:1`);
          }
        }
      }
      expect(failures).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('reflows at 200% text size and at half-width without horizontal overflow or clipped controls', async () => {
    const { context, page } = await open({ colorScheme: 'light' });
    try {
      const measure = () =>
        page.evaluate(() => {
          const buttons = [...document.querySelectorAll('[aria-label="Appearance"] button')];
          const rects = buttons.map((button) => button.getBoundingClientRect());
          const heading = document.querySelector('h1')?.getBoundingClientRect();
          const viewport = window.innerWidth;
          return {
            scrollWidth: document.documentElement.scrollWidth,
            viewport,
            buttons: rects.map((rect) => ({
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            })),
            heading: heading
              ? { left: heading.left, right: heading.right, width: heading.width }
              : null,
          };
        });

      // 200% text size (browser text-only zoom).
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      const zoomed = await measure();
      expect(zoomed.scrollWidth).toBeLessThanOrEqual(zoomed.viewport + 1);
      expect(zoomed.heading?.width).toBeGreaterThan(0);
      expect(zoomed.heading!.right).toBeLessThanOrEqual(zoomed.viewport + 1);
      expect(zoomed.buttons).toHaveLength(3);
      for (const rect of zoomed.buttons) {
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.left).toBeGreaterThanOrEqual(-1);
        expect(rect.right).toBeLessThanOrEqual(zoomed.viewport + 1);
        expect(rect.right - rect.left).toBeGreaterThanOrEqual(40);
      }
      // Segments stay adjacent in one row instead of overlapping.
      for (let index = 1; index < zoomed.buttons.length; index += 1) {
        expect(zoomed.buttons[index]!.left).toBeGreaterThanOrEqual(
          zoomed.buttons[index - 1]!.right - 1,
        );
      }

      // 200% page zoom is a 640 CSS px viewport at this window size.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await page.setViewportSize({ width: 640, height: 900 });
      for (const choice of ['Dark', 'Light'] as const) {
        await page.getByRole('button', { name: choice }).click();
        await expect.poll(async () => (await themeOf(page)).attribute).toBe(choice.toLowerCase());
        const reflowed = await measure();
        expect(reflowed.scrollWidth).toBeLessThanOrEqual(reflowed.viewport + 1);
        expect(reflowed.buttons).toHaveLength(3);
        for (const rect of reflowed.buttons) {
          expect(rect.left).toBeGreaterThanOrEqual(-1);
          expect(rect.right).toBeLessThanOrEqual(reflowed.viewport + 1);
        }
      }
    } finally {
      await context.close();
    }
  });

  it('renders safe retry and blocked failure details in both themes', async () => {
    for (const id of Object.keys(failureCases) as Array<keyof typeof failureCases>) {
      seedFailedRun(join(directory, 'runs'), id);
    }
    const { context, page } = await open({ colorScheme: 'dark' });
    try {
      await page.reload();
      await page.getByRole('group', { name: 'Appearance' }).waitFor();
      const retryPanel = page.getByRole('group', { name: 'Failure details for run retryable-run' });
      const blockedPanel = page.getByRole('group', { name: 'Failure details for run blocked-run' });
      const replayPanel = page.getByRole('group', { name: 'Failure details for run replayed-run' });
      await retryPanel.waitFor({ timeout: 15_000 });
      await blockedPanel.waitFor({ timeout: 15_000 });
      await replayPanel.waitFor({ timeout: 15_000 });
      for (const choice of ['Light', 'Dark'] as const) {
        await page.getByRole('button', { name: choice }).click();
        await expect.poll(async () => (await themeOf(page)).attribute).toBe(choice.toLowerCase());
        const retry = retryPanel.getByRole('button', { name: 'Retry run retryable-run' });
        await retry.waitFor();
        await expect.poll(() => retry.isEnabled()).toBe(true);
        expect((await retry.textContent())?.trim()).toBe('Retry from step 1');
        expect(await blockedPanel.getByRole('button', { name: /Retry/ }).count()).toBe(0);
        const blockedText = await blockedPanel.textContent();
        expect(blockedText).toContain('Retry is off:');
        expect(blockedText).toContain('Save in form: Billing');
        expect(blockedText).toContain('Save in form: Profile');
        expect(await replayPanel.getByRole('button', { name: /^Retry/ }).count()).toBe(0);
        expect(await replayPanel.textContent()).toContain('Earlier completed steps');
        const start = replayPanel.getByRole('button', {
          name: 'Start fresh replay of run replayed-run',
        });
        expect((await start.textContent())?.trim()).toBe('Start fresh replay from step 1');
        await start.click();
        const confirm = page.getByRole('group', {
          name: 'Confirm fresh replay for run replayed-run',
        });
        await confirm.waitFor();
        expect(await confirm.textContent()).toContain('Earlier completed steps interacted');
        expect(await confirm.getByRole('button', { name: /^Confirm fresh replay/ }).count()).toBe(
          1,
        );
        await confirm
          .getByRole('button', { name: 'Cancel fresh replay of run replayed-run' })
          .click();
        await start.waitFor();
        expect(await confirm.count()).toBe(0);

        // Confirming sends the explicit flag to the server and closes the panel.
        await start.click();
        await confirm.waitFor();
        const requestPromise = page.waitForRequest(
          (request) =>
            request.method() === 'POST' && request.url().endsWith('/api/runs/replayed-run/retry'),
        );
        await confirm
          .getByRole('button', { name: 'Confirm fresh replay of run replayed-run' })
          .click();
        const request = await requestPromise;
        expect(request.postDataJSON()).toEqual({ confirmFreshReplay: true });
        await start.waitFor();
        expect(await confirm.count()).toBe(0);
      }
    } finally {
      await context.close();
    }
  });

  it('requires an explicit renewed permission checkbox for consequential actions', async () => {
    seedFailedRun(join(directory, 'runs'), 'renew-permission-run');
    const { context, page } = await open({ colorScheme: 'dark' });
    try {
      await page.reload();
      await page.getByRole('group', { name: 'Appearance' }).waitFor();
      const panel = page.getByRole('group', {
        name: 'Failure details for run renew-permission-run',
      });
      await panel.waitFor({ timeout: 15_000 });
      expect(await panel.textContent()).toContain(
        'Consequential-action permission is not inherited',
      );
      const start = panel.getByRole('button', {
        name: 'Start fresh replay of run renew-permission-run',
      });
      await start.click();
      const confirm = page.getByRole('group', {
        name: 'Confirm fresh replay for run renew-permission-run',
      });
      await confirm.waitFor();
      const confirmText = await confirm.textContent();
      expect(confirmText).toContain('Keeps theme light, pace fast, 1280×720 at 1.5x scale');
      expect(confirmText).toContain('request allowlist is not carried forward');
      expect(confirmText).toContain('saved session state is not carried forward');
      const renew = confirm.getByRole('checkbox', {
        name: 'Renew consequential action permission for run renew-permission-run',
      });
      expect(await renew.isChecked()).toBe(false);
      await renew.check();
      const requestPromise = page.waitForRequest(
        (request) =>
          request.method() === 'POST' &&
          request.url().endsWith('/api/runs/renew-permission-run/retry'),
      );
      await confirm
        .getByRole('button', { name: 'Confirm fresh replay of run renew-permission-run' })
        .click();
      const request = await requestPromise;
      expect(request.postDataJSON()).toEqual({
        confirmFreshReplay: true,
        allowConsequentialActions: true,
        confirmRenewedPermissions: true,
      });
    } finally {
      await context.close();
    }
  });

  it('allows renewed consequential permission on a safe retry', async () => {
    seedFailedRun(join(directory, 'runs'), 'retry-permission-run');
    const { context, page } = await open({ colorScheme: 'dark' });
    try {
      await page.reload();
      await page.getByRole('group', { name: 'Appearance' }).waitFor();
      const panel = page.getByRole('group', {
        name: 'Failure details for run retry-permission-run',
      });
      await panel.waitFor({ timeout: 15_000 });
      const retry = panel.getByRole('button', { name: 'Retry run retry-permission-run' });
      await retry.waitFor();
      const renew = panel.getByRole('checkbox', {
        name: 'Renew consequential action permission for run retry-permission-run',
      });
      expect(await renew.isChecked()).toBe(false);
      await renew.check();
      const requestPromise = page.waitForRequest(
        (request) =>
          request.method() === 'POST' &&
          request.url().endsWith('/api/runs/retry-permission-run/retry'),
      );
      await retry.click();
      const request = await requestPromise;
      expect(request.postDataJSON()).toEqual({
        allowConsequentialActions: true,
        confirmRenewedPermissions: true,
      });
    } finally {
      await context.close();
    }
  });
});
