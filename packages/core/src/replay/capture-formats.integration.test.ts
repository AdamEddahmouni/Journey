import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JourneyProject } from '@journey/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stageLayout } from '../capture/layout.js';
import {
  CAPTURE_FORMATS,
  assertNativeCaptureForStage,
  exportRun,
  recordProject,
  type CaptureFormatId,
} from './index.js';

/**
 * Native 1:1 and 4:5 recording: the browser viewport matches the stage aspect
 * so the composed page fills the frame instead of letterboxing a landscape
 * capture. Capture-only first, then a real export of the square run.
 */
describe('native multi-format capture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'journey-native-formats-'));
  let server: ReturnType<typeof createServer>;
  let base = '';

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Format fixture</title>
    <style>
      body { margin: 0; font-family: sans-serif; background: #10161f; color: #eef3f8; }
      main { padding: 24px; }
      h1 { font-size: 28px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Native format capture</h1>
      <p>Readable copy for square and 4:5 recordings.</p>
      <button type="button">Continue</button>
    </main>
  </body>
</html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    rmSync(dir, { recursive: true, force: true });
  });

  const projectFor = (format: CaptureFormatId): JourneyProject => ({
    schemaVersion: 1,
    name: `Native ${format} capture`,
    target: { url: base },
    presentation: {
      width: CAPTURE_FORMATS[format].presentation.width,
      height: CAPTURE_FORMATS[format].presentation.height,
      fps: 10,
      theme: 'dark',
      motion: 'none',
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: base },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Continue' },
      },
    ],
  });

  it.each(['1:1', '4:5'] as const)(
    'records a native %s viewport and keeps device scale on the manifest',
    async (format) => {
      const preset = CAPTURE_FORMATS[format];
      const result = await recordProject(projectFor(format), {
        outputDir: dir,
        skipExport: true,
        pace: 'fast',
        capture: {
          viewport: preset.viewport,
          deviceScaleFactor: preset.deviceScaleFactor,
        },
      });
      expect(result.frameCount).toBeGreaterThan(0);
      const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
        viewport: { width: number; height: number };
        deviceScaleFactor: number;
      };
      const timeline = JSON.parse(readFileSync(join(result.runDir, 'timeline.json'), 'utf8')) as {
        viewport: { width: number; height: number };
      };
      expect(manifest.viewport).toEqual(preset.viewport);
      expect(timeline.viewport).toEqual(preset.viewport);
      expect(manifest.deviceScaleFactor).toBe(2);
      assertNativeCaptureForStage(manifest.viewport, preset.presentation);
      const layout = stageLayout(preset.presentation, manifest.viewport);
      expect(layout.page.width / layout.page.height).toBeCloseTo(
        preset.viewport.width / preset.viewport.height,
        2,
      );
    },
    60_000,
  );

  it('preserves recorded geometry after a square re-export', async () => {
    const preset = CAPTURE_FORMATS['1:1'];
    const recorded = await recordProject(projectFor('1:1'), {
      outputDir: dir,
      pace: 'fast',
      capture: {
        viewport: preset.viewport,
        deviceScaleFactor: preset.deviceScaleFactor,
      },
    });
    expect(recorded.videoPath).toBeTruthy();
    const exported = await exportRun(recorded.runDir, {
      outputPath: join(recorded.runDir, 'export-square.mp4'),
      cache: false,
    });
    expect(existsSync(exported)).toBe(true);
    const probe = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height,codec_name',
          '-of',
          'json',
          exported,
        ],
        { encoding: 'utf8' },
      ),
    ) as { streams: Array<{ width: number; height: number; codec_name: string }> };
    expect(probe.streams[0]).toMatchObject({ width: 1_080, height: 1_080, codec_name: 'h264' });
    const manifest = JSON.parse(readFileSync(join(recorded.runDir, 'run.json'), 'utf8')) as {
      viewport: { width: number; height: number };
      deviceScaleFactor?: number;
    };
    expect(manifest.viewport).toEqual(preset.viewport);
    expect(manifest.deviceScaleFactor).toBe(2);
  }, 90_000);
});
