import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordProject } from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Full pipeline qualification: real browser, screencast capture, motion
 * composition and FFmpeg encoding. Opt in with JOURNEY_E2E=1 because it needs
 * Chromium and FFmpeg and takes about a minute.
 */
const enabled = process.env.JOURNEY_E2E === '1';

describe.skipIf(!enabled)('end-to-end recording', () => {
  it('records a project and exports a playable 1080p MP4', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = mkdtempSync(join(tmpdir(), 'journey-e2e-'));
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'E2E fixture walkthrough',
        target: { url: `${origin}/landing/` },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/landing/` },
          { id: 'step-002', action: 'scroll', target: { strategy: 'heading', name: 'Features' } },
          { id: 'step-003', action: 'wait', durationMs: 250 },
        ],
      });

      const result = await recordProject(project, {
        outputDir,
        pace: 'fast',
        theme: 'dark',
      });

      expect(result.videoPath).toBeTruthy();
      expect(existsSync(result.videoPath!)).toBe(true);
      expect(statSync(result.videoPath!).size).toBeGreaterThan(10_000);
      expect(result.frameCount).toBeGreaterThan(2);
      expect(result.durationMs).toBeGreaterThan(1_000);

      const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
        status: string;
        video: string;
      };
      expect(manifest.status).toBe('completed');
      expect(manifest.video).toBe('demo.mp4');
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 240_000);
});
