import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordProject } from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Multi-minute recording qualification: real browser, real capture and a
 * real encode over a run longer than two minutes, with bounded storage.
 * Opt in with JOURNEY_LONG=1 because it takes several minutes.
 */
const enabled = process.env.JOURNEY_LONG === '1';

describe.skipIf(!enabled)('multi-minute recording', () => {
  it('records and exports a run longer than two minutes with bounded storage', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = mkdtempSync(join(tmpdir(), 'journey-long-'));
    try {
      // Five 30 s waits (the protocol per-step maximum) plus interactions:
      // the run clock must cross 150 s and still produce a valid export.
      const waits = [1, 2, 3, 4, 5].map((index) => ({
        id: `step-00${index + 1}`,
        action: 'wait' as const,
        durationMs: 30_000,
        scene: index === 1 ? 'Introduction' : 'Long hold',
      }));
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Multi-minute recording',
        target: { url: `${origin}/landing/` },
        // A lower output rate keeps the encode of a long, mostly static run bounded.
        presentation: { width: 1280, height: 720, fps: 10, theme: 'dark', motion: 'none' },
        steps: [{ id: 'step-000', action: 'navigate', url: `${origin}/landing/` }, ...waits],
      });

      const result = await recordProject(project, { outputDir, pace: 'fast' });
      expect(result.videoPath).toBeTruthy();
      expect(existsSync(result.videoPath!)).toBe(true);
      expect(statSync(result.videoPath!).size).toBeGreaterThan(10_000);

      const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
        status: string;
        captureDurationMs: number;
        framesBytes: number;
        frames: number;
        output: { width: number; height: number };
      };
      expect(manifest.status).toBe('completed');
      // The actual recorded interactions span more than two minutes.
      expect(manifest.captureDurationMs).toBeGreaterThan(120_000);
      // Disk use is measured and far below any runaway: a bounded run.
      expect(manifest.framesBytes).toBeGreaterThan(0);
      expect(manifest.framesBytes).toBeLessThan(200 * 1024 * 1024);
      expect(manifest.output).toMatchObject({ width: 1280, height: 720 });
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 900_000);
});
