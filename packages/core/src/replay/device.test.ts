import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devicePreset, projectSchema } from '@journey/protocol';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { newJourneyContext } from '../browser.js';
import { checkChromium } from '../doctor.js';
import { recordProject } from './index.js';

const hasChromium = checkChromium().ok;
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

describe.skipIf(!hasChromium)('device emulation browser context', () => {
  it('creates a mobile context with the preset viewport and touch support', async () => {
    const preset = devicePreset('iphone-15')!;
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await newJourneyContext(browser, {
        viewport: preset.viewport,
        deviceScaleFactor: preset.deviceScaleFactor,
        isMobile: preset.isMobile,
        hasTouch: preset.hasTouch,
      });
      const page = await context.newPage();
      await page.setContent(
        '<meta name="viewport" content="width=device-width, initial-scale=1" /><main><p>device</p></main>',
      );
      const info = await page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        touchPoints: navigator.maxTouchPoints,
      }));
      expect(info.width).toBe(preset.viewport.width);
      expect(info.height).toBe(preset.viewport.height);
      expect(info.touchPoints).toBeGreaterThan(0);
      await context.close();
    } finally {
      await browser.close();
    }
  });
});

describe.skipIf(!hasChromium || !hasFfmpeg)('device recording', () => {
  it('records a mobile viewport and exports a 1080x1920 9:16 video', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html><head><title>Device fixture</title></head><body><main><h1>Device fixture</h1><button type="button">Continue</button></main></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const outputDir = mkdtempSync(join(tmpdir(), 'journey-device-'));
    try {
      const preset = devicePreset('iphone-15')!;
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Device recording',
        target: { url: `${origin}/` },
        presentation: {
          width: preset.stage.width,
          height: preset.stage.height,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
          device: { preset: 'iphone-15', frame: true },
        },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/` },
          { id: 'step-002', action: 'wait', durationMs: 300 },
        ],
      });

      const result = await recordProject(project, {
        outputDir,
        pace: 'fast',
        theme: 'dark',
      });

      expect(result.videoPath).toBeTruthy();
      expect(result.output).toEqual({
        width: 1_080,
        height: 1_920,
        fps: 30,
        frames: expect.any(Number),
      });
      const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
        viewport: { width: number; height: number };
        output: { width: number; height: number };
        status: string;
      };
      expect(manifest.status).toBe('completed');
      expect(manifest.viewport).toEqual(preset.viewport);
      expect(manifest.output).toEqual({
        width: 1_080,
        height: 1_920,
        fps: 30,
        frames: expect.any(Number),
      });

      const timeline = JSON.parse(readFileSync(join(result.runDir, 'timeline.json'), 'utf8')) as {
        viewport: { width: number; height: number };
      };
      expect(timeline.viewport).toEqual(preset.viewport);

      const probe = spawnSync(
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
          result.videoPath!,
        ],
        { encoding: 'utf8' },
      );
      expect(probe.status).toBe(0);
      const parsed = JSON.parse(probe.stdout) as {
        streams?: Array<{ width?: number; height?: number; codec_name?: string }>;
      };
      expect(parsed.streams?.[0]).toMatchObject({
        width: 1_080,
        height: 1_920,
        codec_name: 'h264',
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
});
