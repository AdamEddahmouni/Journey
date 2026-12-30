import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createJourney, type SdkEvent } from './index.js';

/**
 * Real Chromium + FFmpeg qualification for the SDK record/export/run-listing
 * path. Opt in with JOURNEY_SDK_E2E=1; the default unit suite stays fast.
 */
const enabled = process.env.JOURNEY_SDK_E2E === '1';

function hasFfmpeg(): boolean {
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
}

describe.skipIf(!enabled)('SDK real recording E2E', () => {
  it('records a validated project with real Chromium, exports MP4 and lists the run', async () => {
    expect(hasFfmpeg(), 'FFmpeg is required for JOURNEY_SDK_E2E=1').toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'journey-sdk-e2e-'));
    const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>SDK E2E</title></head>
  <body>
    <main>
      <h1>SDK real recording</h1>
      <button id="show" type="button">Show message</button>
      <p id="result" hidden>Hello from Journey SDK</p>
      <script>
        document.getElementById('show').addEventListener('click', () => {
          document.getElementById('result').hidden = false;
        });
      </script>
    </main>
  </body>
</html>`;
    const server = createServer((request, response) => {
      if (request.url === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Could not resolve the local E2E server address.');
      }
      const url = `http://127.0.0.1:${address.port}/`;
      const journey = createJourney({ runsDir: join(dir, 'runs') });
      const events: SdkEvent[] = [];
      const project = {
        schemaVersion: 1 as const,
        name: 'SDK real recording',
        target: { url },
        presentation: {
          width: 1280,
          height: 720,
          fps: 30,
          theme: 'dark' as const,
          motion: 'smooth' as const,
        },
        steps: [
          { id: 'step-001', action: 'navigate' as const, url },
          {
            id: 'step-002',
            action: 'click' as const,
            target: { strategy: 'role' as const, role: 'button', name: 'Show message' },
          },
          {
            id: 'step-003',
            action: 'assert' as const,
            target: { strategy: 'css' as const, selector: '#result' },
            text: 'Hello from Journey SDK',
          },
          { id: 'step-004', action: 'wait' as const, durationMs: 300 },
        ],
      };
      expect(journey.validateProject(project).valid).toBe(true);

      const recording = await journey.record(project, {
        skipExport: true,
        headed: false,
        pace: 'fast',
        theme: 'dark',
        deviceScaleFactor: 1,
        onEvent: (event) => events.push(event),
      });
      expect(recording.videoPath).toBeNull();
      expect(recording.frameCount).toBeGreaterThan(0);
      expect(existsSync(join(recording.runDir, 'demo.journey.json'))).toBe(true);
      expect(
        events.some((event) => event.type === 'progress' && event.operation === 'record'),
      ).toBe(true);

      const exportEvents: SdkEvent[] = [];
      const outputPath = join(recording.runDir, 'sdk-e2e.mp4');
      const exported = await journey.exportRun(recording.runDir, {
        outputPath,
        format: 'mp4',
        quality: 'draft',
        onEvent: (event) => exportEvents.push(event),
      });
      expect(exported.outputPath).toBe(outputPath);
      expect(exported.format).toBe('mp4');
      expect(exported.cacheHit).toBe(false);
      expect(statSync(outputPath).size).toBeGreaterThan(1000);
      expect(exportEvents.map((event) => event.type)).toContain('complete');

      const runs = journey.listRuns(join(dir, 'runs'));
      expect(runs.some((run) => run.id === recording.runDir.split(/[\\/]/).pop())).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
