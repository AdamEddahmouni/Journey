import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

/**
 * Browser-level Studio qualification: the real built UI in a real browser.
 * Skipped until the UI is built (`pnpm build`), since `pnpm verify` builds
 * first and a source-only checkout has no dist.
 */
const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));

/** Poll UI state for up to 10 s; the 1 s default is too short under load. */
function poll<T>(read: () => T | Promise<T>) {
  return expect.poll(read, { timeout: 10_000 });
}

const project = {
  schemaVersion: 1,
  name: 'Imported project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    { id: 'step-002', action: 'wait', durationMs: 500 },
  ],
};

describe.skipIf(!hasUi)('Studio UI', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-ui-'));
    app = await createStudioServer({
      port: 0,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    await page.goto(baseUrl);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  const importProject = async (): Promise<void> => {
    const file = join(directory, 'import.journey.json');
    writeFileSync(file, JSON.stringify(project));
    await page.locator('input[type=file]').setInputFiles(file);
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Imported project');
  };

  it('imports a project, edits presentation, undoes and exports it', async () => {
    await importProject();

    await page.getByLabel('Presentation preset').selectOption({ label: 'Square 1080 (1:1)' });
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1080');
    await poll(() => page.getByLabel('Presentation height').inputValue()).toBe('1080');

    // The square preset pairs the stage with a native browser capture viewport.
    const squareDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const squareDownload = await squareDownloadPromise;
    const squareExport = JSON.parse(readFileSync(await squareDownload.path(), 'utf8')) as {
      presentation: { captureViewport?: { width: number; height: number } };
    };
    expect(squareExport.presentation.captureViewport).toEqual({ width: 1080, height: 1080 });

    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1920');
    await poll(() => page.getByLabel('Presentation height').inputValue()).toBe('1080');

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const finalDownload = await download;
    expect(finalDownload.suggestedFilename()).toBe('Imported-project.journey.json');
    const finalExport = JSON.parse(readFileSync(await finalDownload.path(), 'utf8')) as {
      presentation: { captureViewport?: { width: number; height: number } };
    };
    expect(finalExport.presentation.captureViewport).toBeUndefined();
  }, 120_000);

  it('applies named export presets as atomic undoable state changes', async () => {
    await page.goto(baseUrl);
    await importProject();
    const exportFormat = page.locator('#export-format');

    await page.getByLabel('Named export preset').selectOption({ label: 'Landscape 1080p WebM' });
    await poll(() => exportFormat.inputValue()).toBe('webm');
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1920');

    // Two quick preset changes must not coalesce, and undo must restore both
    // the stage and the paired export format.
    await page.getByLabel('Named export preset').selectOption({ label: 'Vertical 9:16 1080p MP4' });
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1080');
    await poll(() => page.getByLabel('Presentation height').inputValue()).toBe('1920');
    await poll(() => exportFormat.inputValue()).toBe('mp4');

    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1920');
    await poll(() => page.getByLabel('Presentation height').inputValue()).toBe('1080');
    await poll(() => exportFormat.inputValue()).toBe('webm');

    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(() => exportFormat.inputValue()).toBe('mp4');

    await page.getByRole('button', { name: 'Redo' }).click();
    await poll(() => exportFormat.inputValue()).toBe('webm');
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1920');
  }, 120_000);

  it('adds, duplicates and edits a step', async () => {
    await page.goto(baseUrl);
    await importProject();

    await page.getByLabel('Target name').fill('Features');
    await page.getByRole('button', { name: 'Add step' }).click();
    await poll(() => page.locator('ol li[data-step]').count()).toBe(3);

    await page.getByRole('button', { name: 'Duplicate step 3' }).click();
    await poll(() => page.locator('ol li[data-step]').count()).toBe(4);

    await page.getByRole('button', { name: 'Edit step 3' }).click();
    await page.getByLabel('Camera zoom override').fill('1.2');
    await page.getByLabel('Scene').fill('Demo flows');
    await page.getByRole('button', { name: 'Save step' }).click();
    await poll(() => page.getByText('zoom 1.2').count()).toBeGreaterThan(0);
    await poll(() => page.getByText('Demo flows').count()).toBeGreaterThan(0);
  }, 120_000);

  it('manages scenes across steps and confirms project deletion', async () => {
    await page.goto(baseUrl);
    await importProject();

    // Deterministic segmentation from navigation boundaries.
    await page.getByRole('button', { name: 'Auto-scene by navigation' }).click();
    await expect
      .poll(() => page.getByRole('button', { name: 'localhost:3000' }).count())
      .toBeGreaterThan(0);

    // Rename the scene everywhere it appears. Exact matching keeps this
    // selector on the scene header, not the timeline block that also names it.
    await page.getByRole('button', { name: 'localhost:3000', exact: true }).first().click();
    await page.getByLabel('Rename scene localhost:3000').fill('Introduction');
    await page.getByLabel('Rename scene localhost:3000').press('Enter');
    await expect
      .poll(() => page.getByRole('button', { name: 'Introduction' }).count())
      .toBeGreaterThan(0);

    // Clearing removes it from every step.
    await page.getByRole('button', { name: 'Clear scene Introduction' }).click();
    await poll(() => page.getByRole('button', { name: 'Introduction' }).count()).toBe(0);

    // Destructive project deletion asks first, and "Keep" really keeps it.
    await page.getByRole('button', { name: 'Save project' }).click();
    await poll(() => page.getByText('Imported project').count()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Keep' }).click();
    await poll(() => page.getByRole('button', { name: 'Delete' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Yes, delete' }).click();
    await poll(() => page.getByText('No saved projects yet.').count()).toBe(1);
  }, 120_000);

  it('does not overflow horizontally at narrow widths', async () => {
    await page.goto(baseUrl);
    await importProject();
    // The group toolbar is the widest editor addition: show it before measuring.
    await page.getByLabel('Select step 1').check();
    await expect.poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).count()).toBe(1);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  }, 120_000);

  it('types a caption duration without clamping intermediate keystrokes', async () => {
    await page.goto(baseUrl);
    await importProject();
    await page.getByRole('button', { name: 'Add caption' }).click();
    const duration = page.getByLabel('Caption 1 duration');
    await poll(() => duration.inputValue()).not.toBe('');
    await duration.focus();
    await duration.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await duration.pressSequentially('500');
    await duration.press('Enter');
    await poll(() => duration.inputValue()).toBe('500');

    const anchor = page.getByLabel('Caption 1 anchor');
    await anchor.selectOption('end');
    await poll(() => anchor.inputValue()).toBe('end');
    const x = page.getByLabel('Caption 1 X');
    await x.fill('0.25');
    await x.press('Enter');
    await poll(() => x.inputValue()).toBe('0.25');
    await x.fill('');
    await x.press('Enter');
    await poll(() => x.inputValue()).toBe('');
  }, 120_000);

  it('does not record undo entries for unchanged caption number fields', async () => {
    await page.goto(baseUrl);
    await importProject();
    await page.getByRole('button', { name: 'Add caption' }).click();
    await poll(() => page.getByLabel('Caption 1 duration').inputValue()).not.toBe('');
    const layer = page.getByLabel('Caption 1 layer');
    await layer.focus();
    await layer.press('Tab');
    const x = page.getByLabel('Caption 1 X');
    await x.focus();
    await x.press('Tab');
    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(() => page.getByLabel('Caption 1 text').count()).toBe(0);
  }, 120_000);

  it('operates primary controls from the keyboard', async () => {
    await page.goto(baseUrl);
    await importProject();

    // A native select is changed with the arrow keys, not only the mouse.
    await page.getByLabel('Presentation preset').focus();
    await page.keyboard.press('ArrowDown');
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1280');

    // Undo is reachable by focus and activates with Enter.
    await page.getByRole('button', { name: 'Undo' }).focus();
    await page.keyboard.press('Enter');
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1920');
  }, 120_000);

  it('previews recorded scene frames while scrubbing and edits captions, transitions and pacing', async () => {
    const runId = 'run-preview-scenes';
    const runDir = join(directory, 'runs', runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC',
      'base64',
    );
    writeFileSync(join(runDir, 'frames', '001.png'), png);
    writeFileSync(join(runDir, 'frames', '002.png'), png);
    writeFileSync(
      join(runDir, 'frames.json'),
      JSON.stringify([
        { file: '001.png', tMs: 100, presentedAtMs: 100 },
        { file: '002.png', tMs: 1_900, presentedAtMs: 1_900 },
      ]),
    );
    const previewProject = {
      schemaVersion: 1,
      name: 'Preview project',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000', scene: 'Intro' },
        { id: 'step-002', action: 'wait', durationMs: 700, scene: 'Intro' },
        { id: 'step-003', action: 'wait', durationMs: 800, scene: 'Details' },
      ],
    };
    writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(previewProject));
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({ viewport: { width: 1920, height: 1080 }, endedAtMs: 2_000, events: [] }),
    );
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: runId,
        createdAt: '2026-12-30T00:00:00.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: null,
        durationMs: 2_000,
        frames: 2,
        viewport: { width: 1920, height: 1080 },
      }),
    );

    await page.goto(baseUrl);
    await poll(() =>
      page.getByRole('button', { name: `Open project of run ${runId}` }).count(),
    ).toBe(1);
    await page.getByRole('button', { name: `Open project of run ${runId}` }).click();
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Preview project');

    // Real recorded frames back the playhead preview and the two scene thumbnails.
    await poll(() => page.getByLabel('Playhead preview frame').count()).toBe(1);
    await poll(() =>
      page.getByLabel('Playhead preview frame').evaluate((node) => {
        const img = node as HTMLImageElement;
        return img.complete && img.naturalWidth > 0;
      }),
    ).toBe(true);
    const firstSrc = await page.getByLabel('Playhead preview frame').getAttribute('src');
    expect(firstSrc).toContain(`/api/runs/${runId}/frames/001.png`);
    expect(await page.locator('ol[aria-label="Story segment thumbnails"] li').count()).toBe(2);
    await poll(() => page.locator('ol[aria-label="Story segment thumbnails"] img').count()).toBe(2);
    await poll(() =>
      page
        .locator('ol[aria-label="Story segment thumbnails"] img')
        .first()
        .evaluate((node) => {
          const img = node as HTMLImageElement;
          return img.complete && img.naturalWidth > 0;
        }),
    ).toBe(true);

    // Scrubbing the transport updates the preview to the later recorded frame.
    const range = page.getByLabel('Timeline position');
    await range.scrollIntoViewIfNeeded();
    const bounds = await range.boundingBox();
    if (!bounds) throw new Error('Timeline position is not visible.');
    await page.mouse.click(bounds.x + bounds.width * 0.9, bounds.y + bounds.height / 2);
    await poll(() => page.getByLabel('Playhead preview frame').getAttribute('src')).toContain(
      '/frames/002.png',
    );
    expect(await page.getByLabel('Playhead preview frame').getAttribute('src')).not.toBe(firstSrc);

    // A thumbnail seeks the playhead and selects that segment.
    await page.getByRole('button', { name: 'Thumbnail Intro: seek to 0:00.0' }).click();
    await poll(() => page.getByLabel('Timeline position').inputValue()).toBe('0');
    await poll(() => page.getByLabel('Playhead preview frame').getAttribute('src')).toContain(
      '/frames/001.png',
    );

    // With a step still selected, scrubbing into another scene moves the
    // preview badge and pressed thumbnail with the playhead, not the selection.
    await range.scrollIntoViewIfNeeded();
    const scrubBox = await range.boundingBox();
    if (!scrubBox) throw new Error('Timeline position is not visible.');
    await range.click({
      position: { x: Math.round(scrubBox.width * 0.85), y: Math.round(scrubBox.height / 2) },
    });
    await poll(async () => Number(await range.inputValue())).toBeGreaterThan(1_600);
    await poll(() => page.getByLabel('Playhead preview frame').getAttribute('src')).toContain(
      '/frames/002.png',
    );
    await poll(() =>
      page
        .getByRole('button', { name: 'Thumbnail Details: seek to 0:01.6' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      await page
        .getByRole('button', { name: 'Thumbnail Intro: seek to 0:00.0' })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    await poll(() => page.getByLabel('Preview segment: Details').count()).toBe(1);

    // Caption-list editing: add, edit, duplicate and remove rows.
    await page.getByRole('button', { name: 'Add caption' }).click();
    await poll(() => page.getByLabel('Caption 1 text').count()).toBe(1);
    await page.getByLabel('Caption 1 text').fill('Welcome to the demo');
    await page.getByLabel('Caption 1 start').fill('500');
    await page.getByLabel('Caption 1 duration').fill('1500');
    await page.getByRole('button', { name: 'Duplicate caption 1' }).click();
    await poll(() => page.getByLabel('Caption 2 text').count()).toBe(1);
    await page.getByRole('button', { name: 'Remove caption 2' }).click();
    await poll(() => page.getByLabel('Caption 2 text').count()).toBe(0);

    // Clip transition and subject-aware pacing settings.
    await page.getByLabel('Transition style').selectOption('fade');
    await poll(() => page.getByLabel('Transition duration (ms)').count()).toBe(1);
    await page.getByLabel('Transition duration (ms)').fill('750');
    await page.getByLabel('Transition duration (ms)').press('Enter');
    await page.getByLabel('Camera framing').selectOption('subject');
    await page.getByLabel('Cursor pacing').selectOption('deliberate');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const download = await downloadPromise;
    const exported = JSON.parse(readFileSync(await download.path(), 'utf8')) as {
      presentation: {
        sceneTransition?: { kind: string; durationMs?: number };
        pacing?: { camera?: string; cursor?: string };
        elements?: Array<{ kind: string; text?: string; fromMs?: number; durationMs?: number }>;
      };
    };
    expect(exported.presentation.sceneTransition).toEqual({ kind: 'fade', durationMs: 750 });
    expect(exported.presentation.pacing).toEqual({ camera: 'subject', cursor: 'deliberate' });
    const caption = exported.presentation.elements?.find((element) => element.kind === 'caption');
    expect(caption).toMatchObject({
      text: 'Welcome to the demo',
      fromMs: 500,
      durationMs: 1500,
    });
  }, 120_000);
});
