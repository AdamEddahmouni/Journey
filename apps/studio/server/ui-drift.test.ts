import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BASE_COLORS,
  NAV_STEP,
  baseRunSpec,
  makeRun,
} from '../../../packages/core/src/drift/test-helpers.js';
import { listRuns, recordProject } from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { closeServer, listenOnLoopback } from '../../../tests/helpers/fixture-server.js';
import { createStudioServer } from './app.js';

/**
 * Real-browser qualification of the Studio drift workspace: baseline
 * creation, comparison, visual review, masks, repair preview/apply, baseline
 * acceptance/rollback and accessible state handling. Skipped until the UI is
 * built (`pnpm build`).
 */
const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));
const screenshotsDir = fileURLToPath(new URL('../../../artifacts/screenshots', import.meta.url));

function poll<T>(read: () => T | Promise<T>, timeout = 15_000) {
  return expect.poll(read, { timeout });
}

const changedFrame = (x: number, y: number): [number, number, number] =>
  x >= 8 && x < 16 && y >= 8 && y < 16 ? [250, 250, 250] : [200, 100, 50];

describe('Studio drift workspace preconditions', () => {
  it('has a built Studio UI', () => {
    expect(hasUi, 'Run pnpm build before pnpm test:browser').toBe(true);
  });
});

describe.skipIf(!hasUi)('Studio drift workspace', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-drift-ui-'));
    const runsDir = join(directory, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const environment = {
      environment: {
        engine: 'chromium 161',
        browserVersion: '161.0.0',
        deviceScaleFactor: 1,
        fonts: ['DejaVu Sans'],
        appRevision: null,
        fixtureSeed: null,
        recording: null,
        capture: null,
      },
    };
    makeRun(
      join(runsDir, 'baseline-run'),
      baseRunSpec({ runId: 'baseline-run', manifestExtra: environment }),
    );
    makeRun(
      join(runsDir, 'changed-run'),
      baseRunSpec({
        runId: 'changed-run',
        name: 'Studio drift fixture',
        manifestExtra: environment,
        steps: [
          NAV_STEP,
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Old result' },
          },
        ],
        outcomes: [
          {
            stepId: 'step-002',
            status: 'failed',
            code: 'target-loss',
            reason: 'Timeout: could not resolve button "Old result".',
          },
        ],
        frames: [
          { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
          { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
          { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: changedFrame },
        ],
      }),
    );

    app = await createStudioServer({
      port: 0,
      runsDir,
      projectsDir: join(directory, 'projects'),
      driftDir: join(directory, 'drift'),
      uiDir,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    mkdirSync(screenshotsDir, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  it('runs the maintenance workflow end to end with visual review and confirmations', async () => {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Drift workspace' }).click();
    await poll(() => page.getByRole('heading', { name: 'Drift workspace' }).count()).toBe(1);
    await poll(() => page.getByText('No drift baselines yet').count()).toBe(1);

    // Create the first baseline through the form.
    await page.getByLabel('Run for new baseline').selectOption('baseline-run');
    await page.getByRole('button', { name: 'Create baseline' }).click();
    await poll(() => page.getByText(/Baseline "main" created/).count()).toBe(1);
    await poll(() => page.getByRole('heading', { name: /Baseline “main”/ }).count()).toBe(1);

    // Failure state: creating over an existing baseline is refused visibly.
    await page.getByRole('button', { name: 'Create baseline' }).click();
    await poll(() => page.getByText(/already exists/).count()).toBeGreaterThan(0);

    // Error state for a malformed reviewed mask.
    await page.getByRole('button', { name: 'Add mask' }).click();
    await poll(() => page.getByText(/needs an id and a reason/).count()).toBe(1);

    await page.screenshot({
      path: join(screenshotsDir, 'studio-drift-1-workspace.png'),
      fullPage: true,
    });

    // Compare a changed run and inspect the changed step.
    await page.getByLabel('Candidate run').selectOption('changed-run');
    await page.getByRole('button', { name: 'Compare current run' }).click();
    await poll(() => page.getByText('Comparison result').count()).toBe(1);
    await poll(() => page.getByText(/target-loss/).count()).toBeGreaterThan(0);
    await page.getByRole('button', { name: /Inspect step step-002/ }).click();
    await poll(() => page.getByRole('heading', { name: /Step 2:/ }).count()).toBe(1);
    expect(await page.getByRole('heading', { name: 'Semantic target differences' }).count()).toBe(
      1,
    );
    expect(await page.getByRole('heading', { name: 'Objective differences' }).count()).toBe(1);

    const baselineImage = page.getByAltText('Baseline frame for step-002');
    const candidateImage = page.getByAltText('Candidate frame for step-002');
    await poll(async () =>
      baselineImage.evaluate((image) => (image as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0);
    await poll(async () =>
      candidateImage.evaluate((image) => (image as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0);

    // Switch visual modes and review changed regions.
    await page.getByRole('button', { name: 'Overlay' }).click();
    await expect(
      page.getByRole('button', { name: 'Overlay' }).getAttribute('aria-pressed'),
    ).resolves.toBe('true');
    await page.getByRole('button', { name: 'Difference' }).click();
    await expect(
      page.getByRole('button', { name: 'Difference' }).getAttribute('aria-pressed'),
    ).resolves.toBe('true');
    await poll(() => page.getByText(/Region 1:/).count()).toBe(1);
    await poll(() => page.getByTestId('changed-region-0').count()).toBe(1);

    await page.screenshot({
      path: join(screenshotsDir, 'studio-drift-2-comparison.png'),
      fullPage: true,
    });

    // Propose a reviewed mask from a changed region and inspect it in the list.
    await page.getByRole('button', { name: 'Mask region 1' }).click();
    await poll(() =>
      page.getByRole('button', { name: 'Remove mask region-step-002-1' }).count(),
    ).toBe(1);

    // Preview and apply a repair copy; confirmation is required before apply.
    await page.getByLabel('Replacement accessible name').fill('View result');
    await page.getByRole('button', { name: 'Preview repair' }).click();
    const diff = page.getByLabel('Repair project diff');
    await poll(() => diff.count()).toBe(1);
    const diffText = await diff.innerText();
    expect(diffText).toContain('Old result');
    expect(diffText).toContain('View result');
    expect(await page.getByRole('button', { name: 'Apply repair' }).isDisabled()).toBe(true);
    await page.getByLabel('Confirm applying this repair copy').check();
    await page.screenshot({
      path: join(screenshotsDir, 'studio-drift-3-repair-preview.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Apply repair' }).click();
    await poll(() => page.getByText(/Applied repair/).count()).toBe(1);
    await poll(() => page.getByText('Repair history').count()).toBe(1);
    const sourceProject = JSON.parse(
      readFileSync(join(directory, 'runs', 'changed-run', 'demo.journey.json'), 'utf8'),
    ) as { steps: Array<{ target?: { name?: string } }> };
    expect(sourceProject.steps[1]!.target?.name).toBe('Old result');

    // Regeneration cannot start without explicit confirmation.
    const regenerateButton = page.getByRole('button', { name: 'Regenerate video' });
    expect(await regenerateButton.isDisabled()).toBe(true);
    await page.getByLabel('Confirm regenerate video').check();
    expect(await regenerateButton.isDisabled()).toBe(false);

    // Accepting a baseline requires a reviewer and replacement confirmation.
    await page.getByLabel('Reviewer', { exact: true }).fill('Studio Reviewer');
    const acceptButton = page.getByRole('button', { name: 'Accept baseline' });
    expect(await acceptButton.isDisabled()).toBe(true);
    await page.getByLabel(/Confirm replacing the baseline/).check();
    await acceptButton.click();
    await poll(() => page.getByText(/Baseline "main" accepted/).count()).toBe(1);
    await poll(() => page.getByText(/Accepted by Studio Reviewer/).count()).toBe(1);

    // Roll back the accepted baseline with explicit confirmation.
    await page.getByLabel('Rollback reviewer (optional)').fill('Studio Reviewer');
    const rollbackButton = page.getByRole('button', { name: 'Roll back baseline' });
    expect(await rollbackButton.isDisabled()).toBe(true);
    await page.getByLabel('Confirm rolling back to the previous baseline').check();
    await rollbackButton.click();
    await poll(() => page.getByText(/Baseline "main" rolled back/).count()).toBe(1);
    await poll(() => page.getByText(/Rolled back by Studio Reviewer/).count()).toBe(1);

    // Reflows without horizontal overflow on a narrow viewport.
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: join(screenshotsDir, 'studio-drift-4-mobile.png'),
      fullPage: true,
    });
  }, 180_000);
});

describe.skipIf(!hasUi)('Studio candidate repair actions', () => {
  it('discovers, applies, undoes, refuses ambiguous choices and rejects stale proposals', async () => {
    let mode: 'single' | 'ambiguous' = 'single';
    const fixtureServer = createServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname !== '/app') {
        response.writeHead(404).end('Not found');
        return;
      }
      const controls =
        mode === 'ambiguous'
          ? '<button id="a">View result</button> <button id="b">View results</button>'
          : '<button id="a">View result</button>';
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(
        `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Candidate fixture</title></head><body><main><h1>Summary</h1>${controls}</main></body></html>`,
      );
    });
    const port = await listenOnLoopback(fixtureServer);
    const origin = `http://127.0.0.1:${port}`;
    const directory = mkdtempSync(join(tmpdir(), 'journey-studio-candidate-ui-'));
    const runsDir = join(directory, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const environment = {
      environment: {
        engine: 'chromium 161',
        browserVersion: '161.0.0',
        deviceScaleFactor: 1,
        fonts: ['DejaVu Sans'],
        appRevision: null,
        fixtureSeed: null,
        recording: null,
        capture: null,
      },
    };
    const pointRunAtFixture = (runId: string): void => {
      const projectPath = join(runsDir, runId, 'demo.journey.json');
      const document = JSON.parse(readFileSync(projectPath, 'utf8')) as {
        target: { url: string };
        steps: Array<{ id: string; url?: string }>;
      };
      document.target.url = `${origin}/app`;
      for (const step of document.steps) {
        if (step.id === 'step-001') step.url = `${origin}/app`;
      }
      writeFileSync(projectPath, `${JSON.stringify(document, null, 2)}\n`);
    };
    const candidateSpec = (runId: string) =>
      baseRunSpec({
        runId,
        name: 'Candidate fixture run',
        manifestExtra: environment,
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/app` },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Show result' },
          },
        ],
        outcomes: [
          {
            stepId: 'step-002',
            status: 'failed',
            code: 'target-loss',
            reason: 'Timeout: could not resolve button "Show result".',
          },
        ],
        frames: [
          { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
          { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
          { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: changedFrame },
        ],
      });
    makeRun(
      join(runsDir, 'baseline-run'),
      baseRunSpec({ runId: 'baseline-run', manifestExtra: environment }),
    );
    pointRunAtFixture('baseline-run');
    makeRun(join(runsDir, 'single-run'), candidateSpec('single-run'));
    pointRunAtFixture('single-run');
    makeRun(join(runsDir, 'ambiguous-run'), candidateSpec('ambiguous-run'));
    pointRunAtFixture('ambiguous-run');

    const app = await createStudioServer({
      port: 0,
      runsDir,
      projectsDir: join(directory, 'projects'),
      driftDir: join(directory, 'drift'),
      uiDir,
    });
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    try {
      await page.goto(baseUrl);
      await page.getByRole('button', { name: 'Drift workspace' }).click();
      await poll(() => page.getByRole('heading', { name: 'Drift workspace' }).count()).toBe(1);
      await page.getByLabel('Run for new baseline').selectOption('baseline-run');
      await page.getByRole('button', { name: 'Create baseline' }).click();
      await poll(() => page.getByText(/Baseline "main" created/).count()).toBe(1);

      const compareStep = async (runId: string): Promise<void> => {
        await page.getByLabel('Candidate run').selectOption(runId);
        await page.getByRole('button', { name: 'Compare current run' }).click();
        await poll(() => page.getByText('Comparison result').count()).toBe(1);
        await page.getByRole('button', { name: /Inspect step step-002/ }).click();
        await poll(() => page.getByRole('heading', { name: /Step 2:/ }).count()).toBe(1);
      };

      // Successful candidate repair, explicit selection, revalidation and undo.
      await compareStep('single-run');
      await page.getByRole('button', { name: 'Discover candidates' }).click();
      await poll(() => page.getByRole('radio', { name: /View result/ }).count()).toBe(1);
      expect(await page.getByRole('radio').first().isChecked()).toBe(false);
      expect(await page.getByRole('button', { name: 'Preview candidate repair' }).count()).toBe(0);
      await page.getByRole('radio', { name: /View result/ }).check();
      await page.getByRole('button', { name: 'Preview candidate repair' }).click();
      await poll(() => page.getByLabel('Candidate repair project diff').count()).toBe(1);
      const candidateDiff = await page.getByLabel('Candidate repair project diff').innerText();
      expect(candidateDiff).toContain('Show result');
      expect(candidateDiff).toContain('View result');
      expect(await page.getByRole('button', { name: 'Apply candidate repair' }).isDisabled()).toBe(
        true,
      );
      await page.getByLabel('Confirm applying this candidate repair copy').check();
      await page.getByRole('button', { name: 'Apply candidate repair' }).click();
      await poll(() => page.getByText(/Applied candidate repair/).count()).toBeGreaterThan(0);
      await poll(() => page.getByText(/Revalidated immediately before apply/).count()).toBe(1);
      const repairedHistory = (
        await page.evaluate(async () => {
          const response = await fetch('/api/drift/baselines/main/repairs');
          return (await response.json()) as {
            repairs: Array<{
              outputId: string;
              repairs: Array<{ action: string; reviewer: string | null }>;
            }>;
          };
        })
      ).repairs;
      const repairedEntry = repairedHistory.find((entry) => entry.repairs[0]?.action === 'apply');
      expect(repairedEntry).toBeDefined();
      expect(repairedEntry!.repairs[0]).toMatchObject({ action: 'apply', reviewer: null });
      expect(
        (
          JSON.parse(readFileSync(join(runsDir, 'single-run', 'demo.journey.json'), 'utf8')) as {
            steps: Array<{ target?: { name?: string } }>;
          }
        ).steps[1]!.target?.name,
      ).toBe('Show result');

      await page.getByLabel('Repaired copy to undo').selectOption(repairedEntry!.outputId);
      expect(await page.getByRole('button', { name: 'Undo last repair' }).isDisabled()).toBe(true);
      await page.getByLabel('Confirm undoing the last repair in this copy').check();
      await page.getByRole('button', { name: 'Undo last repair' }).click();
      await poll(() => page.getByText(/Undid the last repair/).count()).toBe(1);
      const afterUndo = (
        await page.evaluate(async () => {
          const response = await fetch('/api/drift/baselines/main/repairs');
          return (await response.json()) as {
            repairs: Array<{
              outputId: string;
              repairs: Array<{ action: string }>;
            }>;
          };
        })
      ).repairs.find((entry) => entry.outputId === repairedEntry!.outputId);
      expect(afterUndo?.repairs.map((entry) => entry.action)).toEqual(['undo', 'apply']);
      const repairedProject = JSON.parse(
        readFileSync(
          join(directory, 'drift', 'repairs', 'main', `${repairedEntry!.outputId}.journey.json`),
          'utf8',
        ),
      ) as { steps: Array<{ target?: { name?: string } }> };
      expect(repairedProject.steps[1]!.target?.name).toBe('Show result');

      // Ambiguous matches: nothing is auto-selected and preview is refused until
      // the reviewer explicitly confirms the non-high-confidence choice.
      mode = 'ambiguous';
      await compareStep('ambiguous-run');
      await page.getByRole('button', { name: 'Discover candidates' }).click();
      await poll(() =>
        page.getByText(/Candidates .* are within|ambiguous/i).count(),
      ).toBeGreaterThan(0);
      expect(await page.getByRole('radio').first().isChecked()).toBe(false);
      await page.getByRole('radio').first().check();
      await poll(() =>
        page.getByText(/Ambiguous matches: automatic repair is refused/).count(),
      ).toBe(1);
      const ambiguousPreview = page.getByRole('button', { name: 'Preview candidate repair' });
      expect(await ambiguousPreview.isDisabled()).toBe(true);
      const refusal = await page.evaluate(async () => {
        const session = (await (await fetch('/api/session')).json()) as { token: string };
        const failures: Array<{ baselineId: string; stepId: string; body: string }> = [];
        const discovered = await fetch('/api/drift/baselines/main/repair/discover', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-journey-token': session.token },
          body: JSON.stringify({ runId: 'ambiguous-run', stepId: 'step-002' }),
        });
        const discoveryPayload = (await discovered.json()) as {
          discovery: { candidates: Array<{ candidateId: string }> };
        };
        const response = await fetch('/api/drift/baselines/main/repair/candidates/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-journey-token': session.token },
          body: JSON.stringify({
            runId: 'ambiguous-run',
            stepId: 'step-002',
            discovery: discoveryPayload.discovery,
            candidateId: discoveryPayload.discovery.candidates[0]!.candidateId,
          }),
        });
        failures.push({
          baselineId: 'main',
          stepId: 'step-002',
          body: (await response.text()) || String(response.status),
        });
        return { status: response.status, body: failures[0]!.body };
      });
      expect(refusal.status).toBe(409);
      expect(refusal.body).toContain('repair.ambiguous-candidate');
      await page
        .getByLabel(/Confirm selecting this non-high-confidence candidate explicitly/)
        .check();
      expect(await ambiguousPreview.isDisabled()).toBe(false);

      // Stale proposal: editing the source project after preview rejects apply.
      mode = 'single';
      await compareStep('single-run');
      await page.getByRole('button', { name: 'Discover candidates' }).click();
      await poll(() => page.getByRole('radio', { name: /View result/ }).count()).toBe(1);
      await page.getByRole('radio', { name: /View result/ }).check();
      await page.getByRole('button', { name: 'Preview candidate repair' }).click();
      await poll(() => page.getByLabel('Candidate repair project diff').count()).toBe(1);
      const sourcePath = join(runsDir, 'single-run', 'demo.journey.json');
      const sourceDocument = JSON.parse(readFileSync(sourcePath, 'utf8')) as {
        name: string;
        steps: Array<{ target?: { name?: string } }>;
      };
      writeFileSync(
        sourcePath,
        `${JSON.stringify({ ...sourceDocument, name: 'Edited after candidate preview' }, null, 2)}\n`,
      );
      await page.getByLabel('Confirm applying this candidate repair copy').check();
      await page.getByRole('button', { name: 'Apply candidate repair' }).click();
      await poll(() => page.getByText(/changed after this repair proposal/i).count()).toBe(1);
    } finally {
      await browser.close();
      await app.close();
      await closeServer(fixtureServer);
      rmSync(directory, { recursive: true, force: true });
    }
  }, 240_000);
});

const regenEnabled = process.env.JOURNEY_STUDIO_DRIFT_REGEN === '1';

function probeVideo(path: string): {
  codec: string;
  width: number;
  height: number;
  frames: number;
} {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,nb_frames',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  const parsed = JSON.parse(raw) as {
    streams: Array<{ codec_name: string; width: number; height: number; nb_frames?: string }>;
  };
  const stream = parsed.streams[0]!;
  return {
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    frames: Number(stream.nb_frames ?? '0'),
  };
}

function decodeVideo(path: string): void {
  execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 60_000,
  });
}

describe.skipIf(!hasUi || !regenEnabled)('Studio drift workspace real regeneration', () => {
  it('repairs, regenerates a real video and compares the accepted baseline', async () => {
    const fixturesRoot = fileURLToPath(
      new URL('../../../tests/fixtures/drifting', import.meta.url),
    );
    let liveVersion: 'v1' | 'v2' = 'v1';
    const fixtureServer = createServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const page =
        pathname === '/selective/summary'
          ? 'summary'
          : pathname === '/selective/detail'
            ? 'detail'
            : null;
      if (page === null) {
        response.writeHead(404).end('Not found');
        return;
      }
      const body = readFileSync(join(fixturesRoot, `selective-${liveVersion}`, `${page}.html`));
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
    });
    const port = await listenOnLoopback(fixtureServer);
    const origin = `http://127.0.0.1:${port}`;
    const workspace = mkdtempSync(join(tmpdir(), 'journey-studio-drift-regen-'));
    const runsDir = join(workspace, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const uiApp = await createStudioServer({
      port: 0,
      runsDir,
      projectsDir: join(workspace, 'projects'),
      driftDir: join(workspace, 'drift'),
      uiDir,
    });
    const url = await uiApp.listen({ port: 0, host: '127.0.0.1' });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    mkdirSync(screenshotsDir, { recursive: true });
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Studio drift regeneration demo',
        target: { url: `${origin}/selective/summary` },
        presentation: {
          width: 640,
          height: 360,
          fps: 10,
          theme: 'dark',
          motion: 'smooth',
          captureViewport: { width: 640, height: 360 },
        },
        steps: [
          {
            id: 'step-001',
            action: 'navigate',
            url: `${origin}/selective/summary`,
            scene: 'summary',
          },
          { id: 'step-002', action: 'wait', durationMs: 400, scene: 'summary' },
          {
            id: 'step-003',
            action: 'navigate',
            url: `${origin}/selective/detail`,
            scene: 'detail',
          },
          {
            id: 'step-004',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Show result' },
            scene: 'detail',
          },
          { id: 'step-005', action: 'wait', durationMs: 400, scene: 'detail' },
        ],
      });
      const recorded = await recordProject(project, {
        outputDir: runsDir,
        pace: 'fast',
        theme: 'dark',
        appRevision: 'fixture-v1',
        fixtureSeed: 'studio-drift',
      });
      const sourceRunId = basename(recorded.runDir);
      expect(recorded.videoPath).not.toBeNull();
      liveVersion = 'v2';
      await expect(
        recordProject(project, {
          outputDir: runsDir,
          pace: 'fast',
          theme: 'dark',
          appRevision: 'fixture-v2',
          fixtureSeed: 'studio-drift',
        }),
      ).rejects.toThrow();
      const failedRun = listRuns(runsDir).find((run) => run.status === 'failed');
      expect(failedRun).toBeDefined();
      const candidateRunId = failedRun!.id;

      await page.goto(url);
      await page.getByRole('button', { name: 'Drift workspace' }).click();
      await poll(() => page.getByRole('heading', { name: 'Drift workspace' }).count()).toBe(1);

      await page.getByLabel('Run for new baseline').selectOption(sourceRunId);
      await page.getByRole('button', { name: 'Create baseline' }).click();
      await poll(() => page.getByText(/Baseline "main" created/).count()).toBe(1);

      await page.getByLabel('Candidate run').selectOption(candidateRunId);
      await page.getByRole('button', { name: 'Compare current run' }).click();
      await poll(() => page.getByText('Comparison result').count()).toBe(1);
      await poll(() => page.getByText(/target-loss/).count()).toBeGreaterThan(0);
      await page.getByRole('button', { name: /Inspect step step-004/ }).click();
      await poll(() => page.getByRole('heading', { name: /Step 4:/ }).count()).toBe(1);

      // Discover a ranked replacement from the live v2 page, select it explicitly,
      // preview, revalidate/apply and then regenerate selectively.
      await page.getByRole('button', { name: 'Discover candidates' }).click();
      await poll(() => page.getByText(/high-confidence/).count()).toBeGreaterThan(0);
      expect(await page.getByRole('radio').first().isChecked()).toBe(false);
      await page.getByRole('radio', { name: /View result/ }).check();
      await page.getByRole('button', { name: 'Preview candidate repair' }).click();
      await poll(() => page.getByLabel('Candidate repair project diff').count()).toBe(1);
      const candidateDiff = await page.getByLabel('Candidate repair project diff').innerText();
      expect(candidateDiff).toContain('Show result');
      expect(candidateDiff).toContain('View result');
      await page.getByLabel('Confirm applying this candidate repair copy').check();
      await page.getByRole('button', { name: 'Apply candidate repair' }).click();
      await poll(() => page.getByText(/Applied candidate repair/).count()).toBeGreaterThan(0);
      await poll(() => page.getByText(/Revalidated immediately before apply/).count()).toBe(1);

      await page.getByLabel('Confirm regenerate video').check();
      await page.getByRole('button', { name: 'Regenerate video' }).click();
      await poll(
        () => page.getByRole('heading', { name: 'Regenerated output' }).count(),
        180_000,
      ).toBe(1);

      const regenerations = (
        await page.evaluate(async () => {
          const response = await fetch('/api/drift/regenerations');
          return (await response.json()) as {
            regenerations: Array<{
              runId: string;
              mode: string;
              recapturedSceneIds: string[];
              reusedSceneIds: string[];
              videoUrl: string | null;
              timings: { totalMs: number; captureMs: number; exportMs: number };
            }>;
          };
        })
      ).regenerations;
      expect(regenerations.length).toBeGreaterThan(0);
      const regeneration = regenerations[0]!;
      expect(regeneration.mode).toBe('selective');
      expect(regeneration.recapturedSceneIds).toContain('detail');
      expect(regeneration.reusedSceneIds).toContain('summary');
      expect(regeneration.videoUrl).toBe(`/api/runs/${regeneration.runId}/video`);
      expect(await page.getByLabel('Regenerated video').count()).toBe(1);
      const videoPath = join(runsDir, regeneration.runId, 'demo.mp4');
      expect(existsSync(videoPath)).toBe(true);
      const media = probeVideo(videoPath);
      expect(media).toMatchObject({ codec: 'h264', width: 640, height: 360 });
      expect(media.frames).toBeGreaterThan(0);
      decodeVideo(videoPath);
      await page.screenshot({
        path: join(screenshotsDir, 'studio-drift-5-regenerated.png'),
        fullPage: true,
      });

      // Accept the regenerated run as the new baseline and verify the comparison passes.
      await page.getByLabel('Reviewer', { exact: true }).fill('Studio Reviewer');
      await page.getByLabel(/Confirm replacing the baseline/).check();
      await page.getByRole('button', { name: 'Accept baseline' }).click();
      await poll(() => page.getByText(/Baseline "main" accepted/).count()).toBe(1);
      await poll(() => page.getByText(/Accepted by Studio Reviewer/).count()).toBe(1);

      await page.getByLabel('Candidate run').selectOption(regeneration.runId);
      await page.getByRole('button', { name: 'Compare current run' }).click();
      await poll(() => page.getByText(/pass · drift\.pass/).count(), 60_000).toBeGreaterThan(0);
      await page.screenshot({
        path: join(screenshotsDir, 'studio-drift-6-verified.png'),
        fullPage: true,
      });

      const evidencePath = process.env.JOURNEY_STUDIO_DRIFT_REGEN_EVIDENCE;
      if (evidencePath) {
        mkdirSync(dirname(evidencePath), { recursive: true });
        writeFileSync(
          evidencePath,
          `${JSON.stringify(
            {
              sourceRunId,
              candidateRunId,
              regeneration,
              media,
              decoded: true,
              finalComparison: 'pass',
            },
            null,
            2,
          )}
`,
        );
      }
    } finally {
      await browser.close();
      await uiApp.close();
      await closeServer(fixtureServer);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 300_000);
});
