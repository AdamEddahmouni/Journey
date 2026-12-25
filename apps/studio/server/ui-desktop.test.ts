import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));
const rawRunId = '2026-12-24T00-00-00-000-desktop-recording';
const secondRawRunId = '2026-12-24T00-00-01-000-desktop-recording';
// A valid 1x1 PNG is enough for the Studio projection preview path.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3J0QAAAABJRU5ErkJggg==',
  'base64',
);

function poll<T>(read: () => T | Promise<T>) {
  return expect.poll(read, { timeout: 15_000 });
}

async function holdProjectSave(page: Page, method: 'POST' | 'PUT' = 'POST', afterResponse = false) {
  let releaseSave!: () => void;
  const release = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  let intercepted = false;
  const handler = async (route: Route) => {
    if (route.request().method() === method && !intercepted) {
      intercepted = true;
      if (afterResponse) {
        const response = await route.fetch();
        markHeld();
        await release;
        await route.fulfill({ response });
        return;
      }
      markHeld();
      await release;
    }
    await route.continue();
  };
  const pattern = method === 'POST' ? '**/api/projects' : '**/api/projects/*';
  await page.route(pattern, handler);
  return {
    held,
    release: releaseSave,
    stop: () => page.unroute(pattern, handler),
  };
}

function writeRawSession(
  runsDir: string,
  id = rawRunId,
  instruction = 'Record a desktop note',
  sessionId = 'session-ui-desktop',
): void {
  const runDir = join(runsDir, id);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  writeFileSync(join(runDir, 'frames', '00001.png'), TINY_PNG);
  writeFileSync(join(runDir, 'frames', '00002.png'), TINY_PNG);
  writeFileSync(
    join(runDir, 'session.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.session',
      id: sessionId,
      createdAt: '2026-12-24T00:00:00.000Z',
      platform: 'windows',
      instruction,
      model: { provider: 'script', name: 'scripted' },
      outcome: 'completed',
      entries: [
        {
          action: {
            kind: 'pointer',
            id: 'a1',
            gesture: { type: 'click', point: { x: 130, y: 80 }, button: 'left' },
          },
          app: 'notepad.exe',
          startedAt: '2026-12-24T00:00:00.000Z',
          grounding: {
            strategy: 'ax-exact',
            role: 'Button',
            name: 'Save',
            bounds: { x: 100, y: 50, width: 60, height: 60 },
            confidence: 'high',
          },
          risk: 'reversible',
          decision: 'allow',
          result: 'executed',
          durationMs: 500,
        },
        {
          action: { kind: 'keys', id: 'a2', input: { type: 'text', text: '[redacted 5 chars]' } },
          app: 'notepad.exe',
          startedAt: '2026-12-24T00:00:01.500Z',
          risk: 'reversible',
          decision: 'allow',
          result: 'executed',
          durationMs: 400,
        },
      ],
    }),
  );
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: '00001.png', tMs: 0, width: 320, height: 200, stepId: 'a1', phase: 'before' },
      { file: '00002.png', tMs: 1_500, width: 320, height: 200, stepId: 'a2', phase: 'after' },
    ]),
  );
  writeFileSync(
    join(runDir, 'recording.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.recording',
      sessionId,
      createdAt: '2026-12-24T00:00:00.000Z',
      endedAtMs: 1_900,
      geometry: {
        bounds: { x: 100, y: 50, width: 640, height: 400 },
        frame: { width: 320, height: 200 },
        scale: 0.5,
      },
      viewport: { width: 320, height: 200 },
      frames: 2,
      framesBytes: TINY_PNG.length * 2,
      maxBytes: 1_000_000,
      actions: [
        { id: 'a1', kind: 'pointer', startedAtMs: 0, endedAtMs: 500, result: 'executed' },
        { id: 'a2', kind: 'keys', startedAtMs: 1_500, endedAtMs: 1_900, result: 'executed' },
      ],
    }),
  );
}

describe.skipIf(!hasUi)('Studio desktop session UI', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-ui-m3-'));
    writeRawSession(join(directory, 'runs'));
    writeRawSession(
      join(directory, 'runs'),
      secondRawRunId,
      'Second desktop note',
      'session-ui-desktop-2',
    );
    app = await createStudioServer({
      port: 0,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(baseUrl);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  it('opens a raw session, edits the v2 project and saves it', async () => {
    await poll(() => page.getByRole('heading', { name: 'Agent sessions' }).count()).toBe(1);
    await poll(() => page.getByText('Record a desktop note').count()).toBeGreaterThan(0);
    await poll(() => page.getByText(/2 frame\(s\)/).count()).toBeGreaterThan(0);

    await page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).click();
    await poll(() =>
      page.getByRole('heading', { name: 'Desktop session project (schema v2)' }).count(),
    ).toBe(1);
    await poll(() => page.getByLabel('Desktop project name').inputValue()).toBe(
      'Record a desktop note',
    );
    await poll(() => page.getByTestId('redaction-report').innerText()).toContain(
      '1 of 2 journal entries redacted',
    );
    expect(await page.getByRole('img', { name: 'Desktop recording timeline blocks' }).count()).toBe(
      1,
    );
    await poll(() => page.getByLabel('Scene for desktop step 1').inputValue()).toBe('notepad.exe');
    await poll(() =>
      page.getByText('Saving also updates the source run that Export re-exports.').count(),
    ).toBe(1);

    await page.getByLabel('Desktop project name').fill('Edited desktop UI flow');
    await page.getByLabel('Hold ms for desktop step 1').fill('1200');
    await page.getByLabel('Scene for desktop step 1').fill('Notes');
    await page.getByLabel('Presentation preset').selectOption('Landscape 720p (16:9)');
    await poll(() => page.getByLabel('Presentation width').inputValue()).toBe('1280');
    await poll(() => page.getByLabel('Presentation height').inputValue()).toBe('720');
    await page.getByRole('button', { name: 'Move desktop step 2 up' }).click();
    await poll(() => page.getByLabel('Scene for desktop step 1').inputValue()).toBe('notepad.exe');
    await poll(() => page.getByLabel('Scene for desktop step 2').inputValue()).toBe('Notes');
    await page.getByRole('button', { name: 'Save desktop project' }).click();
    await poll(() => page.getByRole('button', { name: 'Update saved project' }).count()).toBe(1);

    const list = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { host: '127.0.0.1:4317' },
    });
    const summary = (
      list.json() as { projects: Array<{ id: string; name: string; runId?: string }> }
    ).projects.find((entry) => entry.name === 'Edited desktop UI flow');
    expect(summary).toBeDefined();
    expect(summary?.runId).toBeDefined();
    const stored = await app.inject({
      method: 'GET',
      url: `/api/projects/${summary!.id}`,
      headers: { host: '127.0.0.1:4317' },
    });
    const storedBody = stored.json() as {
      runId?: string;
      project: Record<string, unknown>;
    };
    expect(storedBody.runId).toBe(summary?.runId);
    const project = storedBody.project;
    expect(project).toMatchObject({
      schemaVersion: 2,
      kind: 'desktop',
      name: 'Edited desktop UI flow',
      presentation: { width: 1280, height: 720 },
    });
    expect(project.steps).toHaveLength(2);
    expect((project.steps as Array<Record<string, unknown>>)[0]).toMatchObject({
      description: 'type text',
      scene: 'notepad.exe',
      atMs: 0,
    });
    expect((project.steps as Array<Record<string, unknown>>)[1]).toMatchObject({
      description: 'click 130,80',
      holdMs: 1_200,
      scene: 'Notes',
      atMs: 1_400,
    });

    // Saving also updated the linked run that Export re-exports.
    const runDir = join(directory, 'runs', summary!.runId!);
    expect(JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'))).toEqual(project);
    expect(JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'))).toMatchObject({
      endedAtMs: 2_900,
      events: [
        { type: 'type', tMs: 0 },
        { type: 'click', tMs: 1_400 },
      ],
    });
    const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
      tMs: number;
    }>;
    expect(frames.map((frame) => [frame.file, frame.tMs])).toEqual([
      ['00002.png', 400],
      ['00001.png', 1_400],
    ]);
  }, 120_000);

  it('keeps newer edits dirty when they are made during a save', async () => {
    await page.goto(baseUrl);
    await poll(() =>
      page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).count(),
    ).toBe(1);
    await page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).click();
    await poll(() => page.getByLabel('Desktop project name').inputValue()).toBe(
      'Record a desktop note',
    );

    const hold = await holdProjectSave(page);
    const savedResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/projects') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save desktop project' }).click();
    await hold.held;
    await page.getByLabel('Desktop project name').fill('Newer edit during save');
    hold.release();
    const savedResponse = await savedResponsePromise;
    expect(savedResponse.ok()).toBe(true);
    const saved = (await savedResponse.json()) as { id: string };
    await hold.stop();

    const storedResponse = await app.inject({
      method: 'GET',
      url: `/api/projects/${saved.id}`,
      headers: { host: new URL(baseUrl).host },
    });
    const stored = storedResponse.json() as { project: { name: string } };
    expect(stored.project.name).toBe('Record a desktop note');
    await poll(() => page.getByRole('button', { name: 'Update saved project' }).count()).toBe(1);
    expect(await page.getByLabel('Desktop project name').inputValue()).toBe(
      'Newer edit during save',
    );

    // The newer edit is still unsaved, so opening another project must confirm.
    const dialogPromise = page.waitForEvent('dialog', { timeout: 10_000 });
    const openClick = page
      .getByRole('button', { name: `Open session ${rawRunId} in Studio` })
      .click();
    const dialog = await dialogPromise;
    expect(dialog.message()).toContain('Discard unsaved changes');
    await dialog.accept();
    await openClick;
    await poll(() => page.getByRole('button', { name: 'Save desktop project' }).count()).toBe(1);
  }, 120_000);

  it('ignores a stale save response after another project opens', async () => {
    await page.goto(baseUrl);
    await poll(() =>
      page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).count(),
    ).toBe(1);
    await page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).click();
    await poll(() => page.getByLabel('Desktop project name').inputValue()).toBe(
      'Record a desktop note',
    );

    const hold = await holdProjectSave(page);
    const savedResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/projects') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save desktop project' }).click();
    await hold.held;
    await page.getByRole('button', { name: `Open session ${secondRawRunId} in Studio` }).click();
    await poll(() => page.getByLabel('Desktop project name').inputValue()).toBe(
      'Second desktop note',
    );
    hold.release();
    const savedResponse = await savedResponsePromise;
    expect(savedResponse.ok()).toBe(true);
    await hold.stop();

    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (candidate) =>
          candidate.textContent === 'Save desktop project' ||
          candidate.textContent === 'Update saved project',
      );
      return button !== undefined && !(button as HTMLButtonElement).disabled;
    });
    expect(await page.getByRole('button', { name: 'Save desktop project' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Update saved project' }).count()).toBe(0);
    expect(await page.getByLabel('Desktop project name').inputValue()).toBe('Second desktop note');
  }, 120_000);

  it('does not revive a saved id when the project is deleted during an update', async () => {
    await page.goto(baseUrl);
    await poll(() =>
      page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).count(),
    ).toBe(1);
    await page.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).click();
    await poll(() => page.getByLabel('Desktop project name').inputValue()).toBe(
      'Record a desktop note',
    );
    await page.getByLabel('Desktop project name').fill('Delete during save');
    const createResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/projects') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save desktop project' }).click();
    const createResponse = await createResponsePromise;
    expect(createResponse.ok()).toBe(true);
    await poll(() => page.getByRole('button', { name: 'Update saved project' }).count()).toBe(1);
    const row = page.getByRole('listitem').filter({ hasText: 'Delete during save' });
    await poll(() => row.count()).toBe(1);

    const hold = await holdProjectSave(page, 'PUT', true);
    const updateResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' && response.url().includes('/api/projects/'),
    );
    await page.getByRole('button', { name: 'Update saved project' }).click();
    await hold.held;
    await row.getByRole('button', { name: 'Delete' }).click();
    await row.getByRole('button', { name: 'Yes, delete' }).click();
    await poll(() => row.count()).toBe(0);
    hold.release();
    const updateResponse = await updateResponsePromise;
    expect(updateResponse.ok()).toBe(true);
    await hold.stop();

    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (candidate) =>
          candidate.textContent === 'Save desktop project' ||
          candidate.textContent === 'Update saved project',
      );
      return button !== undefined && !(button as HTMLButtonElement).disabled;
    });
    expect(await page.getByRole('button', { name: 'Save desktop project' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Update saved project' }).count()).toBe(0);
    expect(await page.getByRole('alert').count()).toBe(0);
  }, 120_000);
});
