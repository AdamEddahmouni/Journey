import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeServer,
  startFixtureServer,
  startRouteServer,
} from '../../../tests/helpers/fixture-server.js';
import type { HealthCapabilities } from '../shared/types.js';
import { createStudioServer } from './app.js';

/**
 * Browser-level qualification of the J1 start screen: the real built UI,
 * real file chooser and real Studio jobs. The server is started before the
 * browser so each action can be checked end to end.
 */
const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));

function poll<T>(read: () => T | Promise<T>, timeout = 10_000) {
  return expect.poll(read, { timeout });
}

const importable = {
  schemaVersion: 1,
  name: 'Imported start project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    { id: 'step-002', action: 'wait', durationMs: 500 },
  ],
};

const readyCapabilities: HealthCapabilities = {
  recording: {
    ready: true,
    detail: 'Playwright Chromium is installed.',
    hint: 'No action needed.',
  },
  export: {
    ready: true,
    detail: 'FFmpeg and ffprobe are available.',
    hint: 'No action needed.',
  },
};

const missingVideoCapabilities: HealthCapabilities = {
  recording: readyCapabilities.recording,
  export: {
    ready: false,
    detail: 'Missing on PATH: ffmpeg and ffprobe.',
    hint: 'Install FFmpeg and ffprobe, then restart Studio.',
  },
};

describe('Studio start screen preconditions', () => {
  it('has a built Studio UI', () => {
    expect(hasUi, 'Run pnpm build before pnpm test:browser').toBe(true);
  });
});

describe.skipIf(!hasUi)('Studio start screen', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let directory: string;
  let fixture: Awaited<ReturnType<typeof startFixtureServer>>;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-start-ui-'));
    fixture = await startFixtureServer();
    app = await createStudioServer({
      port: 0,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir,
      healthCapabilities: readyCapabilities,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    await closeServer(fixture.server);
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  it('shows the four launch choices and imports a project through the file chooser', async () => {
    await page.goto(baseUrl);
    await poll(() => page.getByRole('heading', { name: 'Start a demonstration' }).count()).toBe(1);
    for (const heading of ['Record from URL', 'Try Signal', 'Open a project', 'Resume run']) {
      expect(await page.getByRole('heading', { name: heading }).count()).toBe(1);
    }

    const file = join(directory, 'import.journey.json');
    writeFileSync(file, JSON.stringify(importable));
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose project file' }).click();
    await (await chooserPromise).setFiles(file);
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Imported start project');
    await poll(() => page.getByRole('heading', { name: 'Start a demonstration' }).count()).toBe(0);
  }, 120_000);

  it('loads the bundled Signal sample project and serves its page', async () => {
    const signalPage = await page.request.get(`${baseUrl}/signal/`);
    expect(signalPage.status()).toBe(200);
    expect(await signalPage.text()).toContain('Signal · Journey sample');

    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Try Signal' }).click();
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Signal audience');
    await poll(() => page.locator('ol li[data-step]').count()).toBe(8);
    await poll(() => page.getByRole('heading', { name: 'Start a demonstration' }).count()).toBe(0);
  }, 120_000);

  it('plans then records from a URL and can cancel the recording', async () => {
    await page.goto(baseUrl);
    await page.getByLabel('Application URL', { exact: true }).fill(`${fixture.origin}/stateful/`);
    await page.getByRole('button', { name: 'Record URL' }).click();
    await poll(
      () => page.getByRole('heading', { name: /Recording · / }).count(),
      90_000,
    ).toBeGreaterThan(0);
    await poll(() => page.getByLabel('Project name').inputValue()).toContain('demonstration');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await poll(
      () => page.getByRole('heading', { name: /Recording · cancelled/ }).count(),
      30_000,
    ).toBeGreaterThan(0);
  }, 180_000);

  it('reconnects to a running server job and completes its plan', async () => {
    const slow = await startRouteServer({
      '/slow': (_request, response) => {
        setTimeout(() => {
          if (response.writableEnded) return;
          response.writeHead(200, { 'content-type': 'text/html' });
          response.end('<html><body><h1>Slow app</h1><button>Continue</button></body></html>');
        }, 3_000);
      },
    });
    try {
      await page.goto(baseUrl);
      const jobId = await page.evaluate(async (url) => {
        const session = (await fetch('/api/session').then((response) => response.json())) as {
          token: string;
        };
        const response = await fetch('/api/plan', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-journey-token': session.token },
          body: JSON.stringify({ url }),
        });
        return ((await response.json()) as { jobId: string }).jobId;
      }, `${slow.origin}/slow`);
      expect(jobId).toBeTruthy();

      await page.reload();
      await poll(() => page.getByRole('button', { name: 'Resume run' }).count(), 10_000).toBe(1);
      await page.getByRole('button', { name: 'Resume run' }).click();
      await poll(() => page.getByLabel('Project name').inputValue(), 60_000).toBe(
        '127.0.0.1 demonstration',
      );
      await poll(
        async () => await page.locator('ol li[data-step]').count(),
        60_000,
      ).toBeGreaterThan(0);
    } finally {
      await closeServer(slow.server);
    }
  }, 90_000);

  it('lists a capture-only run and starts its resume export', async () => {
    const runDir = join(directory, 'runs', 'capture-only');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'capture-only',
        createdAt: '2026-01-01T00:00:00.000Z',
        status: 'captured',
        project: 'demo.journey.json',
        video: null,
        durationMs: null,
        frames: 1,
        viewport: { width: 1280, height: 720 },
      }),
    );
    await page.goto(baseUrl);
    await poll(
      () => page.getByRole('button', { name: 'Resume run capture-only' }).count(),
      10_000,
    ).toBe(1);
    expect(await page.getByText('capture only').count()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Resume run capture-only' }).click();
    await poll(() => page.getByRole('heading', { name: /Export · / }).count(), 10_000).toBe(1);
    // The synthetic capture has no frames to encode, so the job reports a
    // clear failure instead of pretending the export succeeded.
    await poll(() => page.getByRole('heading', { name: /Export · failed/ }).count(), 20_000).toBe(
      1,
    );
  }, 60_000);

  it('reflows the start screen without horizontal overflow at narrow widths', async () => {
    await page.goto(baseUrl);
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }, 60_000);

  it('shows capability warnings and disables Record URL when a tool is missing', async () => {
    const warningDirectory = mkdtempSync(join(tmpdir(), 'journey-studio-start-warning-'));
    const warningApp = await createStudioServer({
      port: 0,
      runsDir: join(warningDirectory, 'runs'),
      projectsDir: join(warningDirectory, 'projects'),
      uiDir,
      healthCapabilities: {
        recording: {
          ready: false,
          detail: 'Chromium is missing.',
          hint: 'Install Chromium first.',
        },
        export: {
          ready: true,
          detail: 'FFmpeg and ffprobe are available.',
          hint: 'No action needed.',
        },
      },
    });
    const warningUrl = await warningApp.listen({ port: 0, host: '127.0.0.1' });
    const warningPage = await browser.newPage();
    try {
      await warningPage.goto(warningUrl);
      await poll(() => warningPage.getByRole('status').count()).toBe(1);
      await poll(() => warningPage.getByText(/Chromium is missing\./).count()).toBe(1);
      expect(await warningPage.getByText(/Install Chromium first\./).count()).toBe(1);
      expect(await warningPage.getByRole('button', { name: 'Record URL' }).isDisabled()).toBe(true);
      expect(await warningPage.getByRole('button', { name: 'Try Signal' }).isDisabled()).toBe(
        false,
      );
    } finally {
      await warningPage.close();
      await warningApp.close();
      rmSync(warningDirectory, { recursive: true, force: true });
    }
  }, 60_000);

  it('explains a missing video encoder and keeps project editing available', async () => {
    const warningDirectory = mkdtempSync(join(tmpdir(), 'journey-studio-export-warning-'));
    const warningApp = await createStudioServer({
      port: 0,
      runsDir: join(warningDirectory, 'runs'),
      projectsDir: join(warningDirectory, 'projects'),
      uiDir,
      healthCapabilities: missingVideoCapabilities,
    });
    const warningUrl = await warningApp.listen({ port: 0, host: '127.0.0.1' });
    const warningPage = await browser.newPage();
    try {
      await warningPage.goto(warningUrl);
      await poll(() => warningPage.getByText(/Missing on PATH: ffmpeg and ffprobe\./).count()).toBe(
        1,
      );
      expect(
        await warningPage.getByText(/Install FFmpeg and ffprobe, then restart Studio\./).count(),
      ).toBe(1);
      expect(await warningPage.getByRole('button', { name: 'Record URL' }).isDisabled()).toBe(true);
      expect(await warningPage.getByRole('button', { name: 'Try Signal' }).isDisabled()).toBe(
        false,
      );
      expect(
        await warningPage.getByText(/You can still load a project and edit it\./).count(),
      ).toBe(1);
      expect(
        await warningPage.getByRole('button', { name: 'Choose project file' }).isDisabled(),
      ).toBe(false);
    } finally {
      await warningPage.close();
      await warningApp.close();
      rmSync(warningDirectory, { recursive: true, force: true });
    }
  }, 60_000);
});
