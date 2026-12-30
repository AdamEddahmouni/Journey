import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordProject } from '@journey/core';
import { PRESENTATION_PRESETS, projectSchema, type PresentationPreset } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Real-media qualification for native landscape, portrait and square capture.
 * Opt in with JOURNEY_MEDIA_FORMATS=1 because it launches Chromium and runs
 * FFmpeg for each format. Set JOURNEY_E2E_KEEP=1 to keep videos and frame
 * samples under artifacts/media-formats/ for visual inspection.
 */
const enabled = process.env.JOURNEY_MEDIA_FORMATS === '1';
const keepArtifacts = process.env.JOURNEY_E2E_KEEP === '1';

const FORMATS: Array<{
  preset: PresentationPreset;
  caption: string;
}> = [
  { preset: 'landscape', caption: 'Landscape reference composition with readable captions' },
  { preset: 'portrait', caption: 'Native 9:16 capture with captions inside the title-safe area' },
  { preset: 'square', caption: 'Native square capture with captions inside the title-safe area' },
];

interface Probe {
  streams?: Array<{
    codec_name?: string;
    codec_type?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
    nb_frames?: string;
  }>;
  format?: { duration?: string };
}

describe.skipIf(!enabled)('native media format recordings', () => {
  it('records and verifies landscape, portrait and square videos with real Chromium and FFmpeg', async () => {
    const { server, origin } = await startFixtureServer();
    const rootOutput = keepArtifacts
      ? join(process.cwd(), 'artifacts', 'media-formats')
      : mkdtempSync(join(tmpdir(), 'journey-media-formats-'));
    if (keepArtifacts) mkdirSync(rootOutput, { recursive: true });
    const url = `${origin}/media-formats/`;
    const summary: Array<Record<string, unknown>> = [];
    try {
      for (const { preset, caption } of FORMATS) {
        const presentationPreset = PRESENTATION_PRESETS[preset];
        const outputDir = join(rootOutput, preset);
        mkdirSync(outputDir, { recursive: true });
        const project = projectSchema.parse({
          schemaVersion: 1,
          name: `Media format ${preset}`,
          target: { url },
          presentation: {
            ...presentationPreset,
            fps: 30,
            theme: 'dark',
            motion: 'smooth',
            brand: {
              name: 'Atlas Studio',
              accent: '#38bdf8',
              logo: { text: 'Atlas Studio', position: 'top-right' },
            },
            elements: [
              { id: 'caption', kind: 'caption', text: caption, fromMs: 0, durationMs: 15_000 },
            ],
          },
          steps: [
            { id: 'step-001', action: 'navigate', url },
            {
              id: 'step-002',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Show result' },
              // Gentle framing keeps the full responsive page visible while
              // still exercising per-step camera zoom in every format.
              motion: { zoom: 1.04 },
            },
            {
              id: 'step-003',
              action: 'assert',
              target: { strategy: 'role', role: 'heading', name: 'Live result' },
              state: 'visible',
            },
            { id: 'step-004', action: 'wait', durationMs: 350 },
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
        expect(result.output).toEqual({
          width: presentationPreset.width,
          height: presentationPreset.height,
          fps: 30,
          frames: result.output?.frames,
        });

        const manifest = JSON.parse(readFileSync(join(result.runDir, 'run.json'), 'utf8')) as {
          status: string;
          viewport: { width: number; height: number };
          output?: { width: number; height: number; fps: number; frames: number };
          timings?: {
            launchMs?: number;
            captureMs?: number;
            rebuildMs?: number;
            renderMs?: number;
            encodeMs?: number;
            exportMs?: number;
          };
          error?: string;
        };
        expect(manifest.status).toBe('completed');
        expect(manifest.viewport).toEqual(presentationPreset.captureViewport);
        expect(manifest.output?.width).toBe(presentationPreset.width);
        expect(manifest.output?.height).toBe(presentationPreset.height);
        expect(manifest.timings?.renderMs ?? 0).toBeGreaterThan(0);
        expect(manifest.timings?.encodeMs ?? 0).toBeGreaterThan(0);
        expect(manifest.timings?.rebuildMs ?? -1).toBeGreaterThanOrEqual(0);

        const timeline = JSON.parse(readFileSync(join(result.runDir, 'timeline.json'), 'utf8')) as {
          viewport: { width: number; height: number };
        };
        expect(timeline.viewport).toEqual(presentationPreset.captureViewport);

        const frames = JSON.parse(
          readFileSync(join(result.runDir, 'frames.json'), 'utf8'),
        ) as Array<{
          file: string;
          width: number;
          height: number;
        }>;
        expect(frames.length).toBeGreaterThan(0);
        const largestFrame = frames.reduce((largest, frame) =>
          frame.width * frame.height > largest.width * largest.height ? frame : largest,
        );
        expect(largestFrame.width).toBe(presentationPreset.captureViewport.width);
        expect(largestFrame.height).toBe(presentationPreset.captureViewport.height);

        const probe = JSON.parse(
          execFileSync(
            'ffprobe',
            [
              '-v',
              'error',
              '-show_entries',
              'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames:format=duration',
              '-of',
              'json',
              result.videoPath!,
            ],
            { encoding: 'utf8' },
          ),
        ) as Probe;
        const video = probe.streams?.find((stream) => stream.codec_type === 'video');
        expect(video?.codec_name).toBe('h264');
        expect(video?.width).toBe(presentationPreset.width);
        expect(video?.height).toBe(presentationPreset.height);
        const [numerator, denominator] = (video?.r_frame_rate ?? '0/1').split('/').map(Number);
        expect((numerator ?? 0) / (denominator ?? 1)).toBeCloseTo(30, 0);
        expect(probe.streams?.some((stream) => stream.codec_type === 'audio')).toBe(false);
        expect(Number(probe.format?.duration)).toBeGreaterThan(1);
        // A full decode proves the file is playable, not just present.
        execFileSync('ffmpeg', ['-v', 'error', '-i', result.videoPath!, '-f', 'null', '-'], {
          stdio: ['ignore', 'ignore', 'pipe'],
        });

        const framePath = join(outputDir, `${preset}-frame.png`);
        execFileSync(
          'ffmpeg',
          ['-v', 'error', '-ss', '1.1', '-i', result.videoPath!, '-frames:v', '1', '-y', framePath],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
        expect(existsSync(framePath)).toBe(true);

        const videoSha256 = createHash('sha256')
          .update(readFileSync(result.videoPath!))
          .digest('hex');
        summary.push({
          preset,
          width: presentationPreset.width,
          height: presentationPreset.height,
          captureViewport: presentationPreset.captureViewport,
          video: result.videoPath,
          frame: framePath,
          sha256: videoSha256,
          bytes: statSync(result.videoPath!).size,
          durationSeconds: Number(probe.format?.duration),
          frames: Number(video?.nb_frames),
          codec: video?.codec_name,
          fps: video?.r_frame_rate,
          manifestTimings: manifest.timings,
          frameCapture: { width: largestFrame.width, height: largestFrame.height },
        });
      }
      const hashes = new Set(summary.map((entry) => entry.sha256));
      expect(hashes.size).toBe(FORMATS.length);
      if (keepArtifacts) {
        writeFileSync(
          join(rootOutput, 'summary.json'),
          `${JSON.stringify({ timestamp: new Date().toISOString(), summary }, null, 2)}\n`,
        );
      }
      console.log(JSON.stringify(summary, null, 2));
    } finally {
      if (!keepArtifacts) rmSync(rootOutput, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 600_000);
});
