import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));
const rawRunId = '2026-12-24T00-00-00-000-desktop-recording';
// A valid 1x1 PNG is enough for the Studio projection preview path.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3J0QAAAABJRU5ErkJggg==',
  'base64',
);

function poll<T>(read: () => T | Promise<T>) {
  return expect.poll(read, { timeout: 15_000 });
}

function writeRawSession(runsDir: string): void {
  const runDir = join(runsDir, rawRunId);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  writeFileSync(join(runDir, 'frames', '00001.png'), TINY_PNG);
  writeFileSync(join(runDir, 'frames', '00002.png'), TINY_PNG);
  writeFileSync(
    join(runDir, 'session.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.session',
      id: 'session-ui-desktop',
      createdAt: '2026-12-24T00:00:00.000Z',
      platform: 'windows',
      instruction: 'Record a desktop note',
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
      sessionId: 'session-ui-desktop',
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
});
