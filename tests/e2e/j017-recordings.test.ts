import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discover, planDeterministic, recordProject } from '@journey/core';
import type { CapturedFrame, Timeline } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * J017 representative recordings: the same automatic J015 plans as J016 are
 * recorded through the J017 capture/composition pipeline, then verified as
 * media (dimensions, rate, frame count, duration, full decode) instead of
 * being trusted because a file exists.
 *
 * Opt in with JOURNEY_J017=1. Output goes to artifacts/j017/recordings/
 * (gitignored); the J016 set is preserved as the before-capture-timing
 * baseline.
 */
const enabled = process.env.JOURNEY_J017 === '1';
const label = process.env.JOURNEY_J017_LABEL ?? 'j017-improved';

const FIXTURES = [
  '/landing/',
  '/spa/',
  '/forms/',
  '/dashboard/',
  '/configurator/',
  '/hostile/',
  '/shop/',
];

const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

interface ProbeStream {
  codec_name?: string;
  codec_type?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  nb_frames?: string;
  duration?: string;
}

function probe(video: string): {
  video: ProbeStream | undefined;
  hasAudio: boolean;
  duration: number;
} {
  const result = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames,duration:format=duration',
        '-of',
        'json',
        video,
      ],
      { encoding: 'utf8' },
    ),
  ) as { streams?: ProbeStream[]; format?: { duration?: string } };
  return {
    video: result.streams?.find((stream) => stream.codec_type === 'video'),
    hasAudio: result.streams?.some((stream) => stream.codec_type === 'audio') ?? false,
    duration: Number(result.format?.duration),
  };
}

/** Throws on any decode error: "the file exists" is not a media check. */
function decode(video: string): void {
  execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

interface RecordedFixture {
  path: string;
  steps: number;
  runDir: string | null;
  video: string | null;
  frames: number | null;
  captureDurationMs: number | null;
  mediaDurationMs: number | null;
  output: { width: number; height: number; fps: number; frames: number } | null;
  frameLagMs: { median: number; max: number } | null;
  wallMs: number | null;
  error?: string;
}

describe.skipIf(!enabled)('J017 representative recordings', () => {
  it('records one automatically planned demonstration per fixture with verified media', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = join(process.cwd(), 'artifacts', 'j017', 'recordings', label);
    mkdirSync(outputDir, { recursive: true });
    const index: RecordedFixture[] = [];

    try {
      for (const path of FIXTURES) {
        const url = `${origin}${path}`;
        const startedAt = Date.now();
        try {
          const discovery = await discover(url, {
            maxPages: 10,
            maxDepth: 2,
            timeoutMs: 45_000,
            headless: true,
          });
          const steps = planDeterministic(discovery);
          const project: JourneyProject = {
            schemaVersion: 1,
            name: `J017 ${path}`,
            target: { url },
            presentation,
            steps,
          };
          const result = await recordProject(project, {
            outputDir: join(outputDir, path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')),
            pace: 'fast',
            theme: 'dark',
          });
          expect(result.videoPath).toBeTruthy();

          const media = probe(result.videoPath!);
          expect(media.video?.codec_name).toBe('h264');
          expect(media.video?.width).toBe(presentation.width);
          expect(media.video?.height).toBe(presentation.height);
          expect(media.hasAudio).toBe(false);
          decode(result.videoPath!);

          const runDir = result.runDir;
          const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
            status: string;
            durationMs: number | null;
            captureDurationMs?: number;
            frames: number;
            output?: { width: number; height: number; fps: number; frames: number };
          };
          expect(manifest.status).toBe('completed');
          expect(manifest.output).toEqual({
            width: presentation.width,
            height: presentation.height,
            fps: presentation.fps,
            frames: Number(media.video?.nb_frames),
          });
          // The manifest is the encoded media, within one output frame.
          expect(media.duration).toBeCloseTo((manifest.durationMs ?? 0) / 1000, 2);

          const frames = JSON.parse(
            readFileSync(join(runDir, 'frames.json'), 'utf8'),
          ) as CapturedFrame[];
          const lags = frames
            .filter((frame) => frame.presentedAtMs !== undefined)
            .map((frame) => frame.tMs - frame.presentedAtMs!);
          index.push({
            path,
            steps: steps.length,
            runDir,
            video: result.videoPath,
            frames: manifest.frames,
            captureDurationMs: manifest.captureDurationMs ?? null,
            mediaDurationMs: manifest.durationMs,
            output: manifest.output ?? null,
            frameLagMs: lags.length ? { median: median(lags), max: Math.max(...lags) } : null,
            wallMs: Date.now() - startedAt,
          });
          console.log(
            `${path}: ${manifest.frames} frames, ${manifest.durationMs?.toFixed(0)} ms media, median frame lag ${median(lags).toFixed(1)} ms`,
          );
        } catch (error) {
          index.push({
            path,
            steps: 0,
            runDir: null,
            video: null,
            frames: null,
            captureDurationMs: null,
            mediaDurationMs: null,
            output: null,
            frameLagMs: null,
            wallMs: Date.now() - startedAt,
            error: error instanceof Error ? error.message : String(error),
          });
          console.log(`${path}: FAILED ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      writeFileSync(join(outputDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
      await closeServer(server);
    }

    expect(index.filter((entry) => entry.video !== null)).toHaveLength(FIXTURES.length);
  }, 1_500_000);

  it('honors alternative presentation sizes in a real recording', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = join(
      process.cwd(),
      'artifacts',
      'j017',
      'recordings',
      `${label}-resolutions`,
    );
    mkdirSync(outputDir, { recursive: true });

    try {
      for (const size of [
        { width: 1280, height: 720 },
        { width: 1920, height: 1200 },
      ]) {
        const url = `${origin}/landing/`;
        const project: JourneyProject = {
          schemaVersion: 1,
          name: `J017 resolution ${size.width}x${size.height}`,
          target: { url },
          presentation: { ...presentation, ...size },
          steps: [
            { id: 'step-001', action: 'navigate', url },
            {
              id: 'step-002',
              action: 'scroll',
              target: { strategy: 'heading', name: 'Frequently asked questions' },
            },
            { id: 'step-003', action: 'wait', durationMs: 250 },
          ],
        };
        const result = await recordProject(project, {
          outputDir: join(outputDir, `${size.width}x${size.height}`),
          pace: 'fast',
          theme: 'dark',
        });
        const media = probe(result.videoPath!);
        expect(media.video?.width).toBe(size.width);
        expect(media.video?.height).toBe(size.height);
        decode(result.videoPath!);
        console.log(`${size.width}x${size.height}: ${result.videoPath}`);
      }
    } finally {
      await closeServer(server);
    }
  }, 600_000);

  it('captures a delayed application state change at its real time', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = join(process.cwd(), 'artifacts', 'j017', 'recordings', `${label}-delayed`);
    mkdirSync(outputDir, { recursive: true });

    try {
      const url = `${origin}/delayed/`;
      const project: JourneyProject = {
        schemaVersion: 1,
        name: 'J017 delayed content',
        target: { url },
        presentation,
        steps: [
          { id: 'step-001', action: 'navigate', url },
          { id: 'step-002', action: 'wait', durationMs: 2_600 },
        ],
      };
      const result = await recordProject(project, {
        outputDir,
        pace: 'fast',
        theme: 'dark',
      });
      const runDir = result.runDir;
      const timeline = JSON.parse(
        execFileSync(
          'node',
          [
            '-e',
            `process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(runDir, 'timeline.json'))},'utf8'))`,
          ],
          { encoding: 'utf8' },
        ),
      ) as Timeline;
      const frames = JSON.parse(
        execFileSync(
          'node',
          [
            '-e',
            `process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(runDir, 'frames.json'))},'utf8'))`,
          ],
          { encoding: 'utf8' },
        ),
      ) as CapturedFrame[];
      const navigateAt = timeline.events.find((event) => event.type === 'navigate')?.tMs ?? 0;
      const lateFrames = frames.filter(
        (frame) => (frame.presentedAtMs ?? frame.tMs) > navigateAt + 1_900,
      );
      // The fixture replaces its placeholder 2 s after load: the capture must
      // contain a frame of that new state, not freeze on the placeholder.
      expect(lateFrames.length).toBeGreaterThan(0);
      probe(result.videoPath!);
      decode(result.videoPath!);
      console.log(`delayed: ${frames.length} frames, ${lateFrames.length} after the 2 s change`);
    } finally {
      await closeServer(server);
    }
  }, 600_000);
});
