import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportRun,
  frameDrift,
  recordProject,
  REPLAY_FIDELITY_TOLERANCE,
  summarizeFidelity,
  type FrameDrift,
} from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Replay fidelity: record a small run, re-export it from its stored frames and
 * timeline, and compare the two videos frame by frame with the metric in
 * `packages/core/src/replay/fidelity.ts`.
 *
 * Opt in with JOURNEY_FIDELITY=1 (or `pnpm replay:fidelity`) because it needs
 * Chromium and FFmpeg and performs a real recording; `pnpm test` runs only the
 * metric's unit tests. The comparison is deterministic for one run, but every
 * invocation records a new run with new timing, so numbers are per-run rather
 * than comparable across runs.
 */
const enabled = process.env.JOURNEY_FIDELITY === '1';
const keepArtifacts = process.env.JOURNEY_FIDELITY_KEEP === '1';

interface VideoInfo {
  width: number;
  height: number;
  fps: number;
}

function probeVideo(path: string): VideoInfo {
  const output = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,r_frame_rate',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(output) as {
    streams?: Array<{ width?: number; height?: number; r_frame_rate?: string }>;
  };
  const stream = parsed.streams?.[0];
  if (!stream?.width || !stream.height || !stream.r_frame_rate) {
    throw new Error(`Could not probe the video stream of ${path}.`);
  }
  const [numerator, denominator] = stream.r_frame_rate.split('/').map(Number);
  return {
    width: stream.width,
    height: stream.height,
    fps: (numerator ?? 0) / (denominator ?? 1),
  };
}

/** Decode a video to raw RGB frames on disk, one file read per frame later. */
function decodeToRaw(video: string, rawPath: string): void {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    video,
    '-an',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-y',
    rawPath,
  ]);
}

function readExactly(fd: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) {
    const read = readSync(fd, buffer, offset, buffer.length - offset, null);
    if (read === 0) throw new Error('Unexpected end of a decoded video.');
    offset += read;
  }
}

/** Compare two raw RGB streams frame by frame, in bounded memory. */
function compareRawFrames(
  originalPath: string,
  replayPath: string,
  frameBytes: number,
): { drifts: FrameDrift[]; originalFrames: number; replayFrames: number } {
  const originalFrames = Math.floor(statSync(originalPath).size / frameBytes);
  const replayFrames = Math.floor(statSync(replayPath).size / frameBytes);
  const pairs = Math.min(originalFrames, replayFrames);
  const originalFd = openSync(originalPath, 'r');
  const replayFd = openSync(replayPath, 'r');
  try {
    const original = Buffer.alloc(frameBytes);
    const replay = Buffer.alloc(frameBytes);
    const drifts: FrameDrift[] = [];
    for (let index = 0; index < pairs; index += 1) {
      readExactly(originalFd, original);
      readExactly(replayFd, replay);
      drifts.push(frameDrift(original, replay));
    }
    return { drifts, originalFrames, replayFrames };
  } finally {
    closeSync(originalFd);
    closeSync(replayFd);
  }
}

const round = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

describe.skipIf(!enabled)('replay fidelity', () => {
  it('re-exports the recording within the documented tolerance', async () => {
    const { server, origin } = await startFixtureServer();
    // artifacts/ is gitignored: keep the run and its report for inspection.
    const outputDir = keepArtifacts
      ? join(process.cwd(), 'artifacts', 'replay-fidelity')
      : mkdtempSync(join(tmpdir(), 'journey-fidelity-'));
    if (keepArtifacts) mkdirSync(outputDir, { recursive: true });
    const scratch = mkdtempSync(join(tmpdir(), 'journey-fidelity-frames-'));
    try {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Replay fidelity fixture',
        target: { url: `${origin}/landing/` },
        // Small and slow on purpose: the smallest run that still exercises
        // pointer motion, camera framing, a click ripple and multiple frames.
        presentation: { width: 1_280, height: 720, fps: 10, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/landing/` },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'link', name: 'Pricing' },
          },
          { id: 'step-003', action: 'wait', durationMs: 250 },
        ],
      });
      // Defaults only: run.json does not store the record-time pace or theme
      // override, so a fidelity check has to compare like with like.
      const run = await recordProject(project, { outputDir });
      const originalVideo = run.videoPath;
      if (!originalVideo || !existsSync(originalVideo)) {
        throw new Error('The recording produced no video to compare against.');
      }

      // Export outside the run directory: a re-export inside it rewrites
      // run.json's video pointer and loses the original recording's name.
      const replayVideo = join(scratch, 'replay.mp4');
      await exportRun(run.runDir, { outputPath: replayVideo });

      const original = probeVideo(originalVideo);
      const replay = probeVideo(replayVideo);
      expect({ width: replay.width, height: replay.height }).toEqual({
        width: original.width,
        height: original.height,
      });
      expect(replay.fps).toBeCloseTo(original.fps, 3);

      const originalRaw = join(scratch, 'original.rgb');
      const replayRaw = join(scratch, 'replay.rgb');
      decodeToRaw(originalVideo, originalRaw);
      decodeToRaw(replayVideo, replayRaw);
      const frameBytes = original.width * original.height * 3;
      const { drifts, originalFrames, replayFrames } = compareRawFrames(
        originalRaw,
        replayRaw,
        frameBytes,
      );

      const report = summarizeFidelity(drifts, {
        fps: original.fps,
        tolerance: REPLAY_FIDELITY_TOLERANCE,
      });
      const summary = {
        fixture: 'tests/fixtures/landing',
        run: run.runDir,
        originalVideo,
        replayVideo,
        frames: { original: originalFrames, replay: replayFrames, compared: report.frames },
        meanAbsDiff: round(report.mean),
        p95AbsDiff: round(report.p95),
        maxAbsDiff: round(report.max),
        worstFrame: report.worstFrame,
        worstAtMs: report.worstAtMs,
        tolerance: report.tolerance,
        withinTolerance: report.withinTolerance,
        failures: report.failures,
      };
      console.log(JSON.stringify(summary, null, 2));
      if (keepArtifacts) {
        writeFileSync(
          join(run.runDir, 'fidelity-report.json'),
          `${JSON.stringify(summary, null, 2)}\n`,
        );
      }

      expect(originalFrames).toBe(replayFrames);
      expect(report.withinTolerance, report.failures.join('; ')).toBe(true);
    } finally {
      if (!keepArtifacts && existsSync(outputDir)) {
        rmSync(outputDir, { recursive: true, force: true });
      }
      rmSync(scratch, { recursive: true, force: true });
      await closeServer(server);
    }
  }, 240_000);
});
