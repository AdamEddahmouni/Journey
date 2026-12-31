import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page, type Request } from 'playwright';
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

  it('previews composed transitions, captions and pacing while editing before re-export', async () => {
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
        { file: '001.png', tMs: 0, presentedAtMs: 0 },
        { file: '002.png', tMs: 1_000, presentedAtMs: 1_000 },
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
      JSON.stringify({
        viewport: { width: 1920, height: 1080 },
        endedAtMs: 1_900,
        events: [
          { type: 'navigate', tMs: 0, url: 'http://localhost:3000', scene: 'Intro' },
          {
            type: 'click',
            tMs: 1_000,
            x: 700,
            y: 400,
            box: { x: 650, y: 370, width: 100, height: 60 },
            label: 'Details action',
            scene: 'Details',
          },
          { type: 'wait', tMs: 1_800, durationMs: 100, scene: 'Details' },
        ],
      }),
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
        durationMs: 2_400,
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

    // The composed preview (export compositor, current edits) and the scene
    // thumbnails (raw recorded frames) both come from the linked run.
    const previewImage = () => page.getByLabel('Playhead preview frame');
    const composedImage = () =>
      page.locator('img[aria-label="Playhead preview frame"][data-preview-kind="composed"]');
    const editsSummary = () => page.getByLabel('Applied edits');
    const previewText = async () => (await page.getByLabel('Playback preview').textContent()) ?? '';
    const summaryText = async () => (await editsSummary().textContent()) ?? '';
    await poll(() => composedImage().count()).toBe(1);
    await poll(() =>
      composedImage().evaluate((node) => {
        const img = node as HTMLImageElement;
        return img.complete && img.naturalWidth > 0;
      }),
    ).toBe(true);
    const firstSrc = await previewImage().getAttribute('src');
    expect(firstSrc).toMatch(/^data:image\/jpeg;base64,/);
    await poll(previewText).toContain('Composed preview: current edits applied.');
    expect(await summaryText()).toContain('Transition: Cut');
    expect(await summaryText()).toContain('Captions: None');
    expect(await summaryText()).toContain('Camera: Adaptive');
    expect(await summaryText()).toContain('Cursor: Natural');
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
    const thumbnailSrc = await page
      .locator('ol[aria-label="Story segment thumbnails"] img')
      .first()
      .getAttribute('src');
    expect(thumbnailSrc).toContain(`/api/runs/${runId}/frames/001.png`);

    // Scrubbing the transport re-renders the composed preview.
    const range = page.getByLabel('Timeline position');
    await range.scrollIntoViewIfNeeded();
    const bounds = await range.boundingBox();
    if (!bounds) throw new Error('Timeline position is not visible.');
    await page.mouse.click(bounds.x + bounds.width * 0.9, bounds.y + bounds.height / 2);
    await poll(async () => Number(await range.inputValue())).toBeGreaterThan(2_000);
    await poll(() => previewImage().getAttribute('src')).not.toBe(firstSrc);
    await poll(() => composedImage().count()).toBe(1);

    // A thumbnail seeks the playhead and selects that segment.
    await page.getByRole('button', { name: 'Thumbnail Intro: seek to 0:00.0' }).click();
    await poll(() => page.getByLabel('Timeline position').inputValue()).toBe('0');
    await poll(() => previewImage().getAttribute('src')).toBe(firstSrc);

    // With a step still selected, scrubbing into another scene moves the
    // preview badge and pressed thumbnail with the playhead, not the selection.
    await range.scrollIntoViewIfNeeded();
    const scrubBox = await range.boundingBox();
    if (!scrubBox) throw new Error('Timeline position is not visible.');
    await range.click({
      position: { x: Math.round(scrubBox.width * 0.85), y: Math.round(scrubBox.height / 2) },
    });
    await poll(async () => Number(await range.inputValue())).toBeGreaterThan(1_600);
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
    await poll(async () =>
      Number(await composedImage().getAttribute('data-preview-t')),
    ).toBeGreaterThan(1_500);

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

    // Transition and subject-aware pacing edits appear in the preview.
    await page.getByLabel('Transition style').selectOption('fade');
    await poll(() => page.getByLabel('Transition duration (ms)').count()).toBe(1);
    await page.getByLabel('Transition duration (ms)').fill('750');
    await page.getByLabel('Transition duration (ms)').press('Enter');
    await page.getByLabel('Camera framing').selectOption('subject');
    await page.getByLabel('Cursor pacing').selectOption('deliberate');
    await page.getByRole('button', { name: 'Thumbnail Details: seek to 0:01.6' }).click();
    await poll(() => range.inputValue()).toBe('1600');
    await poll(summaryText).toContain('Fade · 750 ms');
    await poll(summaryText).toContain('Subject focus · 1.80×');
    await poll(summaryText).toContain('Deliberate');
    await poll(summaryText).toContain('Welcome to the demo');
    const boundarySrc = await previewImage().getAttribute('src');

    // Scrubbing into the fade shows a partial blend and keeps the caption.
    // Set the range value directly so a narrow transport cannot place the
    // click inside the thumb's hit area.
    await range.evaluate((node, next) => {
      const input = node as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, String(next));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, 1_800);
    await poll(async () => Number(await range.inputValue())).toBeGreaterThan(1_700);
    expect(Number(await range.inputValue())).toBeLessThan(1_900);
    await poll(() => previewImage().getAttribute('src')).not.toBe(boundarySrc);
    await poll(summaryText).toMatch(/Fade · 750 ms · [1-9]\d?%/);
    await poll(summaryText).toContain('Welcome to the demo');
    await poll(summaryText).toContain('Subject focus');
    await poll(summaryText).toContain('Deliberate');

    // Playback keeps rendering composed frames; pausing settles the preview.
    const beforePlaySrc = await previewImage().getAttribute('src');
    const beforePlayValue = Number(await range.inputValue());
    await page.getByRole('button', { name: 'Play timeline' }).click();
    await poll(async () => Number(await range.inputValue())).toBeGreaterThan(beforePlayValue + 150);
    await page.getByRole('button', { name: 'Pause timeline' }).click();
    await poll(() => previewImage().getAttribute('src')).not.toBe(beforePlaySrc);
    await poll(previewText).toContain('Composed preview: current edits applied.');
    await poll(() => composedImage().count()).toBe(1);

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

  it('supports compare, guides, caption checks, prefetch cache, clip export and export status', async () => {
    const runId = 'run-preview-tools';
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
        { file: '001.png', tMs: 0, presentedAtMs: 0, width: 640, height: 360 },
        { file: '002.png', tMs: 800, presentedAtMs: 800, width: 640, height: 360 },
      ]),
    );
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({
        viewport: { width: 640, height: 360 },
        endedAtMs: 1_200,
        events: [
          { type: 'navigate', tMs: 0, url: 'http://localhost:3000', scene: 'Intro' },
          {
            type: 'click',
            tMs: 800,
            x: 320,
            y: 180,
            box: { x: 300, y: 160, width: 40, height: 40 },
            label: 'Go',
            scene: 'Details',
          },
          { type: 'wait', tMs: 1_100, durationMs: 100, scene: 'Details' },
        ],
      }),
    );
    const previewProject = {
      schemaVersion: 1,
      name: 'Preview tools project',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000', scene: 'Intro' },
        { id: 'step-002', action: 'wait', durationMs: 700, scene: 'Details' },
        { id: 'step-003', action: 'wait', durationMs: 500, scene: 'Details' },
      ],
    };
    writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(previewProject));
    writeFileSync(join(runDir, 'clip-2026-12-29T00-00-00-000Z.mp4'), 'old clip');
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: runId,
        createdAt: '2026-12-30T00:00:00.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: null,
        durationMs: 2_400,
        frames: 2,
        viewport: { width: 640, height: 360 },
      }),
    );

    const requests: Array<{ timesMs?: number[] }> = [];
    const onRequest = (request: Request) => {
      if (request.method() !== 'POST' || !request.url().endsWith('/preview-frames')) return;
      try {
        const body = JSON.parse(request.postData() ?? '{}') as { timesMs?: unknown };
        if (Array.isArray(body.timesMs)) {
          requests.push({ timesMs: body.timesMs as number[] });
        }
      } catch {
        // Ignore non-JSON requests.
      }
    };
    page.on('request', onRequest);
    try {
      await page.goto(baseUrl);
      await poll(() =>
        page.getByRole('button', { name: `Open project of run ${runId}` }).count(),
      ).toBe(1);
      await page.getByRole('button', { name: `Open project of run ${runId}` }).click();
      await poll(() => page.getByLabel('Project name').inputValue()).toBe('Preview tools project');

      const preview = page.getByLabel('Playback preview');
      const composedImage = () =>
        page.locator('img[aria-label="Playhead preview frame"][data-preview-kind="composed"]');
      const previewText = async () => (await preview.textContent()) ?? '';
      const range = page.getByLabel('Timeline position');
      const setRange = async (value: number) => {
        await range.evaluate((node, next) => {
          const input = node as HTMLInputElement;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(input, String(next));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, value);
      };
      await poll(() => composedImage().count()).toBe(1);
      const firstSrc = await composedImage().getAttribute('src');
      expect(firstSrc).toMatch(/^data:image\/jpeg;base64,/);

      // Scrub away, then return: the cached frame comes back without another
      // request for time 0.
      await setRange(2_000);
      await poll(() => composedImage().getAttribute('src')).not.toBe(firstSrc);
      await page.getByRole('button', { name: 'Thumbnail Intro: seek to 0:00.0' }).click();
      await poll(() => range.inputValue()).toBe('0');
      await poll(() => composedImage().getAttribute('src')).toBe(firstSrc);
      expect(
        requests.filter((entry) => entry.timesMs?.length === 1 && entry.timesMs[0] === 0).length,
      ).toBe(1);

      // Playback prefetches a window of composed frames in one batch.
      await page.getByRole('button', { name: 'Play timeline' }).click();
      await poll(async () => Number(await range.inputValue())).toBeGreaterThan(150);
      await poll(() => requests.some((entry) => (entry.timesMs?.length ?? 0) > 1)).toBe(true);
      await page.getByRole('button', { name: 'Pause timeline' }).click();
      await poll(() => composedImage().count()).toBe(1);

      // Safe-area guides and the recorded comparison view are opt-in toggles.
      await page.getByRole('button', { name: 'Safe-area guides' }).click();
      await poll(() => preview.locator('[data-safe-area="action"]').count()).toBe(1);
      expect(await preview.locator('[data-safe-area="title"]').count()).toBe(1);
      await page.getByRole('button', { name: 'Safe-area guides' }).click();
      await poll(() => preview.locator('[data-safe-area="action"]').count()).toBe(0);

      await page.getByRole('button', { name: 'Compare with recorded' }).click();
      await poll(() => preview.locator('[data-compare="split"]').count()).toBe(1);
      expect(await preview.locator('img[aria-label="Recorded comparison frame"]').count()).toBe(1);
      expect(await composedImage().count()).toBe(1);
      await page.getByRole('button', { name: 'Compare with recorded' }).click();
      await poll(() => preview.locator('[data-compare="split"]').count()).toBe(0);

      // Export status starts unknown, then matches after a one-click re-export.
      const exportStatus = page.getByLabel('Export status');
      await poll(async () => (await exportStatus.textContent()) ?? '').toContain(
        'No export record for this run yet.',
      );
      await page.getByRole('button', { name: 'Re-export with current edits' }).click();
      await poll(async () => (await exportStatus.textContent()) ?? '').toContain(
        'Matches the last export.',
      );
      const afterExport = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
        video: string | null;
        lastExport?: { format: string };
      };
      expect(afterExport.video).toMatch(/^export-.*\.mp4$/);
      expect(afterExport.lastExport?.format).toBe('mp4');

      // An edit marks the export as stale and names the area that changed.
      await page.getByLabel('Transition style').selectOption('fade');
      await poll(async () => (await exportStatus.textContent()) ?? '').toContain(
        'Not exported yet: Transition.',
      );

      // Keep the newest exported clip automatically. Rule edits are a draft
      // until applied; the existing old clip is currently the only clip.
      const retention = page.getByRole('group', { name: 'Automatic clip retention' });
      const retentionRule = page.getByLabel('Clip retention rule');
      const applyRetention = retention.getByRole('button', { name: 'Apply retention rule' });
      await poll(() => retention.count()).toBe(1);
      expect(await retention.textContent()).toContain('The main video and export record stay.');
      expect(await applyRetention.isDisabled()).toBe(true);
      await retentionRule.selectOption('newest');
      const newestInput = page.getByLabel('Newest clips to keep');
      await poll(() => newestInput.inputValue()).toBe('3');
      expect(await applyRetention.isDisabled()).toBe(false);
      await newestInput.fill('1');
      await newestInput.press('Enter');
      await applyRetention.click();
      await poll(async () =>
        page.evaluate(() => localStorage.getItem('journey.clipRetention.v1')),
      ).toContain('"mode":"newest","keep":1,"days":7');

      // A scene or transition clip exports the exact run-clock span and plays
      // in the video panel without replacing the run's main video.
      await page.getByRole('button', { name: /^Thumbnail Details: seek to/ }).click();
      await poll(() => page.getByRole('button', { name: /^Export transition clip/ }).count()).toBe(
        1,
      );
      expect(await page.getByRole('button', { name: /^Export scene clip/ }).count()).toBe(1);
      await page.getByRole('button', { name: /^Export transition clip/ }).click();
      const video = page.locator('video[aria-label="Demonstration video"]');
      await poll(async () => (await video.getAttribute('src')) ?? '').toContain('/clips/clip-');
      const clipSrc = await video.getAttribute('src');
      expect(clipSrc).toMatch(/\/api\/runs\/run-preview-tools\/clips\/clip-[A-Za-z0-9._-]+\.mp4$/);
      const clipStatus = await page.evaluate(
        async (url) => (await fetch(url)).status,
        clipSrc ?? '',
      );
      expect(clipStatus).toBe(200);
      const afterClip = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
        video: string | null;
      };
      expect(afterClip.video).toMatch(/^export-.*\.mp4$/);

      const clipFile = (clipSrc ?? '').split('/').pop() ?? '';
      expect(clipFile).toMatch(/^clip-.+\.mp4$/);
      const cleanup = page.getByRole('group', { name: 'Exported clip cleanup' });
      const cleanupButton = page.getByRole('button', {
        name: `Clean up exported clips for run ${runId}`,
      });
      const manifestBeforeCleanup = readFileSync(join(runDir, 'run.json'), 'utf8');
      const mainVideoPath = join(runDir, afterClip.video ?? '');
      const mainVideoBefore = readFileSync(mainVideoPath);

      // The clip export triggers retention: the old clip goes, while the new
      // clip stays in the video panel and the main video and manifest remain.
      await poll(() => existsSync(join(runDir, 'clip-2026-12-29T00-00-00-000Z.mp4'))).toBe(false);
      expect(existsSync(join(runDir, clipFile))).toBe(true);
      expect(await video.getAttribute('src')).toBe(clipSrc);
      await poll(async () => (await cleanup.textContent()) ?? '').toContain('Removed 1 clip');
      await poll(async () => (await cleanupButton.textContent()) ?? '').toContain(
        'Clean up clips (1)',
      );
      expect(readFileSync(mainVideoPath)).toEqual(mainVideoBefore);
      expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestBeforeCleanup);

      // Manual cleanup asks once, then removes only the remaining clip file.
      await cleanupButton.click();
      await poll(async () => (await cleanup.textContent()) ?? '').toContain(
        'Remove 1 exported clip (',
      );
      expect(await cleanup.textContent()).toContain('The main video and export record stay.');
      // The safer choice gets focus, and Keep returns focus to the button.
      const keepButton = cleanup.getByRole('button', { name: 'Keep' });
      await poll(async () => keepButton.evaluate((node) => node === document.activeElement)).toBe(
        true,
      );
      await keepButton.click();
      await poll(() => cleanupButton.count()).toBe(1);
      await poll(async () =>
        cleanupButton.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(existsSync(join(runDir, clipFile))).toBe(true);
      await cleanupButton.click();
      await poll(async () => cleanup.getByRole('button', { name: 'Remove clips' }).count()).toBe(1);
      await cleanup.getByRole('button', { name: 'Remove clips' }).click();
      await poll(() => existsSync(join(runDir, clipFile))).toBe(false);
      expect(readFileSync(mainVideoPath)).toEqual(mainVideoBefore);
      expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestBeforeCleanup);
      await poll(() => video.count()).toBe(0);
      await poll(async () => (await cleanup.textContent()) ?? '').toContain('Removed 1 clip');
      await poll(() => cleanupButton.count()).toBe(0);

      // A day-based rule removes clips older than the limit and keeps newer
      // ones. Typing 30 character by character must not apply 3 on the way.
      const dayMs = 24 * 60 * 60 * 1_000;
      const stamp = (at: number): string =>
        new Date(at).toISOString().replace(/[:.]/g, '-').slice(0, 23);
      const recentClip = `clip-${stamp(Date.now() - 5 * dayMs)}.mp4`;
      const oldClip = `clip-${stamp(Date.now() - 40 * dayMs)}.webm`;
      writeFileSync(join(runDir, recentClip), 'recent clip');
      writeFileSync(join(runDir, oldClip), 'old clip');
      const savedBeforeDays = await page.evaluate(() =>
        localStorage.getItem('journey.clipRetention.v1'),
      );
      await retentionRule.selectOption('days');
      const daysInput = page.getByLabel('Clip retention days');
      await poll(() => daysInput.inputValue()).toBe('7');
      expect(existsSync(join(runDir, oldClip))).toBe(true);
      expect(existsSync(join(runDir, recentClip))).toBe(true);
      await daysInput.fill('');
      await daysInput.pressSequentially('30');
      await daysInput.press('Enter');
      expect(existsSync(join(runDir, oldClip))).toBe(true);
      expect(existsSync(join(runDir, recentClip))).toBe(true);
      expect(await page.evaluate(() => localStorage.getItem('journey.clipRetention.v1'))).toBe(
        savedBeforeDays,
      );
      await applyRetention.click();
      await poll(() => existsSync(join(runDir, oldClip))).toBe(false);
      expect(existsSync(join(runDir, recentClip))).toBe(true);
      await poll(async () =>
        page.evaluate(() => localStorage.getItem('journey.clipRetention.v1')),
      ).toContain('"mode":"days","keep":1,"days":30');
      await poll(async () => (await cleanup.textContent()) ?? '').toContain('Removed 1 clip');
      await poll(async () => (await cleanupButton.textContent()) ?? '').toContain(
        'Clean up clips (1)',
      );
      expect(readFileSync(mainVideoPath)).toEqual(mainVideoBefore);
      expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestBeforeCleanup);
      // Switching modes keeps both remembered numbers.
      await retentionRule.selectOption('newest');
      await poll(() => page.getByLabel('Newest clips to keep').inputValue()).toBe('1');
      expect(existsSync(join(runDir, recentClip))).toBe(true);
      await retentionRule.selectOption('off');
      await applyRetention.click();
      await poll(async () =>
        page.evaluate(() => localStorage.getItem('journey.clipRetention.v1')),
      ).toContain('"mode":"off","keep":1,"days":30');
      await poll(() => page.getByLabel('Newest clips to keep').count()).toBe(0);

      // Caption checks report truncated text and clear when it fits.
      await page.getByRole('button', { name: 'Thumbnail Intro: seek to 0:00.0' }).click();
      await page.getByRole('button', { name: 'Add caption' }).click();
      await poll(() => page.getByLabel('Caption 1 text').count()).toBe(1);
      await page
        .getByLabel('Caption 1 text')
        .fill(
          'This caption is much too long to fit on one line and will be cut off in the exported video. '.repeat(
            2,
          ),
        );
      await page.getByLabel('Caption 1 start').fill('0');
      await page.getByLabel('Caption 1 duration').fill('2000');
      await setRange(500);
      await poll(async () => (await previewText()).includes('Caption cut off in the export')).toBe(
        true,
      );
      await page.getByLabel('Caption 1 text').fill('Short caption');
      await poll(async () =>
        (await previewText()).includes('Caption fits the title-safe area'),
      ).toBe(true);
      await poll(() => preview.getByLabel('Caption checks').count()).toBe(1);
    } finally {
      page.off('request', onRequest);
    }
  }, 120_000);

  it('falls back to the recorded frame when the run cannot be composed', async () => {
    const runId = 'run-preview-fallback';
    const runDir = join(directory, 'runs', runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC',
      'base64',
    );
    writeFileSync(join(runDir, 'frames', '001.png'), png);
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify([{ file: '001.png', tMs: 0 }]));
    writeFileSync(
      join(runDir, 'demo.journey.json'),
      JSON.stringify({
        schemaVersion: 1,
        name: 'Fallback preview project',
        target: { url: 'http://localhost:3000' },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://localhost:3000', scene: 'Intro' },
        ],
      }),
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
        durationMs: 1_000,
        frames: 1,
        viewport: { width: 1920, height: 1080 },
      }),
    );

    await page.goto(baseUrl);
    await poll(() =>
      page.getByRole('button', { name: `Open project of run ${runId}` }).count(),
    ).toBe(1);
    await page.getByRole('button', { name: `Open project of run ${runId}` }).click();
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Fallback preview project');
    const recorded = page.locator(
      'img[aria-label="Playhead preview frame"][data-preview-kind="recorded"]',
    );
    await poll(() => recorded.count()).toBe(1);
    expect(await recorded.getAttribute('src')).toContain(`/api/runs/${runId}/frames/001.png`);
    await poll(
      async () => (await page.getByLabel('Playback preview').textContent()) ?? '',
    ).toContain('Composed preview unavailable. Showing the recorded frame.');
    await poll(
      async () => (await page.getByLabel('Playback preview').textContent()) ?? '',
    ).toContain('no recorded timeline or frames');
    expect(await recorded.count()).toBe(1);

    // A paused failure retries twice; when the run becomes composable the
    // preview recovers without a seek or edit.
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({ viewport: { width: 1920, height: 1080 }, endedAtMs: 1_000, events: [] }),
    );
    const composed = page.locator(
      'img[aria-label="Playhead preview frame"][data-preview-kind="composed"]',
    );
    await poll(() => composed.count()).toBe(1);
    await poll(async () =>
      composed.evaluate((node) => {
        const img = node as HTMLImageElement;
        return img.complete && img.naturalWidth > 0;
      }),
    ).toBe(true);
    await poll(
      async () => (await page.getByLabel('Playback preview').textContent()) ?? '',
    ).toContain('Composed preview: current edits applied.');
    await poll(() => page.getByLabel('Applied edits').count()).toBe(1);
  }, 120_000);
});
