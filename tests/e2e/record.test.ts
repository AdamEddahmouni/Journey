import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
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
const keepArtifacts = process.env.JOURNEY_E2E_KEEP === '1';

describe.skipIf(!enabled)('end-to-end recording', () => {
  it('records a project and exports a playable 1080p MP4', async () => {
    const { server, origin } = await startFixtureServer();
    // Opt-in retention for visual inspection: artifacts/ is gitignored.
    if (keepArtifacts) mkdirSync(join(process.cwd(), 'artifacts', 'e2e'), { recursive: true });
    const outputDir = keepArtifacts
      ? mkdtempSync(join(process.cwd(), 'artifacts', 'e2e', 'run-'))
      : mkdtempSync(join(tmpdir(), 'journey-e2e-'));
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'E2E fixture walkthrough',
        target: { url: `${origin}/landing/` },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/landing/` },
          // Below the fold: the scroll must actually move so the recording
          // exercises real capture frames, not a suppressed no-op.
          {
            id: 'step-002',
            action: 'scroll',
            target: { strategy: 'heading', name: 'Frequently asked questions' },
          },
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

      // Enforce the documented media contract, not just "a file exists".
      // ffprobe ships with FFmpeg, which this opt-in test already requires.
      const probe = JSON.parse(
        execFileSync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_name,codec_type,width,height,r_frame_rate:format=duration',
            '-of',
            'json',
            result.videoPath!,
          ],
          { encoding: 'utf8' },
        ),
      ) as {
        streams?: Array<{
          codec_name?: string;
          codec_type?: string;
          width?: number;
          height?: number;
          r_frame_rate?: string;
        }>;
        format?: { duration?: string };
      };

      const video = probe.streams?.find((stream) => stream.codec_type === 'video');
      expect(video?.codec_name).toBe('h264');
      expect(video?.width).toBe(1920);
      expect(video?.height).toBe(1080);
      const [fpsNumerator, fpsDenominator] = (video?.r_frame_rate ?? '0/1').split('/').map(Number);
      expect((fpsNumerator ?? 0) / (fpsDenominator ?? 1)).toBeCloseTo(30, 0);
      expect(probe.streams?.some((stream) => stream.codec_type === 'audio')).toBe(false);
      expect(Number(probe.format?.duration)).toBeGreaterThan(1);
    } finally {
      if (keepArtifacts) {
        console.log(`Recording artifacts kept in ${outputDir}`);
      } else {
        rmSync(outputDir, { recursive: true, force: true });
      }
      await closeServer(server);
    }
  }, 240_000);

  it('records a capture-only run as captured, not completed', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = mkdtempSync(join(tmpdir(), 'journey-e2e-'));
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Capture only',
        target: { url: `${origin}/landing/` },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/landing/` },
          { id: 'step-002', action: 'wait', durationMs: 100 },
        ],
      });
      const result = await recordProject(project, { outputDir, pace: 'fast', skipExport: true });
      expect(result.videoPath).toBeNull();
      expect(result.output).toBeNull();
      expect(existsSync(join(result.runDir, 'demo.mp4'))).toBe(false);

      const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
        status: string;
        video: string | null;
        durationMs: number | null;
        captureDurationMs?: number;
        browserEngine?: string;
        browserEngineProbe?: { engine: string; supported: boolean; checks: unknown[] };
      };
      // An intentional capture-only run is honest about having no video.
      expect(manifest.status).toBe('captured');
      expect(manifest.video).toBeNull();
      expect(manifest.durationMs).toBeNull();
      expect(manifest.captureDurationMs).toBeGreaterThan(0);
      // The manifest carries the live capability probe for the engine that ran.
      expect(manifest.browserEngine).toBe('chromium');
      expect(manifest.browserEngineProbe?.engine).toBe('chromium');
      expect(manifest.browserEngineProbe?.supported).toBe(true);
      expect(manifest.browserEngineProbe?.checks).toHaveLength(6);
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 240_000);

  it('records a cancelled run as cancelled with a manifest', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = mkdtempSync(join(tmpdir(), 'journey-e2e-'));
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Cancelled',
        target: { url: `${origin}/landing/` },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [{ id: 'step-001', action: 'navigate', url: `${origin}/landing/` }],
      });
      const controller = new AbortController();
      controller.abort();
      await expect(
        recordProject(project, { outputDir, pace: 'fast', signal: controller.signal }),
      ).rejects.toThrow(/cancel/i);

      const runDir = readdirSync(outputDir)[0]!;
      const manifest = JSON.parse(readFileSync(join(outputDir, runDir, 'run.json'), 'utf8')) as {
        status: string;
        failureStage?: string;
        video: string | null;
      };
      expect(manifest.status).toBe('cancelled');
      expect(manifest.failureStage).toBe('capture');
      expect(manifest.video).toBeNull();
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 240_000);
});
