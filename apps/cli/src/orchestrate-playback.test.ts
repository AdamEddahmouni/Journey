import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Playback wiring without a browser binary: `previewProject` and `exportRun`
 * are replaced so the test checks the resolved project, the forwarded options
 * and that the browser path sends no terminal adapter work. The real preview
 * and export paths are covered by the integration tests in orchestrate.test.ts.
 */

const mocks = vi.hoisted(() => ({
  preview: vi.fn(async (_project: unknown, _options?: unknown) => ({
    events: [],
    recoveries: [],
    endedAtMs: 0,
  })),
  render: vi.fn(async (_runDir: string, _options?: unknown) => '/tmp/unused.mp4'),
}));

vi.mock('@journey/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@journey/core')>();
  return { ...actual, previewProject: mocks.preview, exportRun: mocks.render };
});

import { parseOrchestration } from '@journey/protocol';
import { createLocalPlayback, parseProjectMappings } from './orchestrate/playback.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-orchestrate-playback-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

const browserProject = {
  schemaVersion: 1,
  name: 'Browser playback',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    {
      id: 'step-002',
      action: 'hover',
      target: { strategy: 'role', role: 'button', name: 'Start' },
    },
  ],
};

const document = parseOrchestration({
  schemaVersion: 1,
  kind: 'orchestration',
  id: 'playback-test',
  name: 'Playback test',
  createdAt: '2026-12-31T00:00:00.000Z',
  targets: [],
  failurePolicy: 'stop',
  steps: [{ type: 'playback', id: 'intro', project: { id: 'browser-demo', schemaVersion: 1 } }],
});

describe('local playback wiring', () => {
  it('plays a browser project through previewProject with the resolved options', async () => {
    const dir = tempDir();
    const file = join(dir, 'browser.journey.json');
    writeFileSync(file, JSON.stringify(browserProject));
    const { playback, playbacks } = createLocalPlayback(
      document,
      parseProjectMappings([`browser-demo=${file}`]),
      { headed: true, allowConsequentialActions: false },
    );
    const reference = { id: 'browser-demo', schemaVersion: 1 as const };
    expect(playback.resolve(reference)).toBe(true);
    const controller = new AbortController();

    await playback.play(reference, { signal: controller.signal });

    expect(mocks.preview).toHaveBeenCalledTimes(1);
    const call = mocks.preview.mock.calls[0];
    expect(call?.[0]).toEqual(browserProject);
    expect(call?.[1]).toMatchObject({
      headed: true,
      allowConsequentialActions: false,
      signal: controller.signal,
    });
    expect(playbacks).toEqual([{ projectId: 'browser-demo', schemaVersion: 1 }]);
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('forwards headless, consequential opt-in and progress options to previewProject', async () => {
    const dir = tempDir();
    const file = join(dir, 'browser.journey.json');
    writeFileSync(file, JSON.stringify(browserProject));
    const onMessage = vi.fn();
    const { playback } = createLocalPlayback(
      document,
      parseProjectMappings([`browser-demo=${file}`]),
      { headed: false, allowConsequentialActions: true, onMessage },
    );
    const reference = { id: 'browser-demo', schemaVersion: 1 as const };

    await playback.play(reference, {});

    const call = mocks.preview.mock.calls[0];
    expect(call?.[1]).toMatchObject({
      headed: false,
      allowConsequentialActions: true,
      onProgress: onMessage,
    });
  });
});
