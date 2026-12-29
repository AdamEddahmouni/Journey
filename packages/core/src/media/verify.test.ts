import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameGaps, verifyMediaOutput } from './verify.js';

/**
 * Output verification against real FFmpeg-encoded files. Like the media
 * integration suite, this skips where FFmpeg is not installed.
 */
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const directory = mkdtempSync(join(tmpdir(), 'journey-verify-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function encode(name: string, extraArgs: string[], filter?: string): string {
  const output = join(directory, name);
  const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=15:d=1'];
  if (filter !== undefined) args.push('-vf', filter);
  args.push(...extraArgs, output);
  const result = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = result.stderr.trim() || String(result.error ?? 'no stderr');
    throw new Error(`ffmpeg failed for ${name} (${String(result.status)}): ${detail}`);
  }
  return output;
}

describe('frameGaps', () => {
  it('reports waits longer than 1.5 frame intervals as the extra wait', () => {
    expect(frameGaps([0, 100, 200, 400, 500], 100)).toEqual({
      gaps: [{ atMs: 200, gapMs: 100 }],
      maxGapMs: 100,
    });
    expect(frameGaps([0, 100, 200], 100)).toEqual({ gaps: [], maxGapMs: 0 });
    expect(frameGaps([0, 100, 200], undefined)).toEqual({ gaps: [], maxGapMs: 0 });
  });
});

describe.skipIf(!hasFfmpeg)('verifyMediaOutput', () => {
  // Fixtures are encoded inside the suite so a skipped run never spawns ffmpeg.
  let fixtures!: { mp4: string; webm: string; gif: string; still: string; gap: string };
  beforeAll(() => {
    fixtures = {
      mp4: encode('sample.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']),
      webm: encode('sample.webm', ['-c:v', 'libvpx-vp9', '-b:v', '100k']),
      gif: encode('sample.gif', [], 'fps=15,split[a][b];[a]palettegen[p];[b][p]paletteuse'),
      still: encode('still.png', ['-frames:v', '1']),
      gap: encode(
        'gap.mp4',
        ['-fps_mode', 'passthrough', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
        'setpts=PTS+if(gt(N\\,7)\\,0.5/TB\\,0)',
      ),
    };
  }, 90_000);

  it('passes a clean MP4 that matches the expected shape and timing', () => {
    const report = verifyMediaOutput(fixtures.mp4, {
      format: 'mp4',
      width: 320,
      height: 180,
      fps: 15,
      frames: 15,
      durationMs: 1_000,
    });
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.codec).toBe('h264');
    expect(report.container).toContain('mp4');
    expect(report.width).toBe(320);
    expect(report.height).toBe(180);
    expect(report.fps).toBe(15);
    expect(report.frames).toBe(15);
    expect(report.durationMs).toBe(1_000);
    expect(report.firstFrameMs).toBe(0);
    expect(report.lastFrameMs).toBeCloseTo(933.3, 1);
    expect(report.gaps).toEqual([]);
    expect(report.maxGapMs).toBe(0);
    expect(report.decodeOk).toBe(true);
    expect(report.decodeError).toBeNull();
  }, 60_000);

  it('lists every mismatch against the expected export settings', () => {
    const report = verifyMediaOutput(fixtures.mp4, {
      format: 'mp4',
      width: 640,
      height: 360,
      fps: 30,
      frames: 30,
      durationMs: 2_000,
    });
    expect(report.ok).toBe(false);
    const text = report.issues.join('\n');
    expect(text).toContain('Width is 320px; expected 640px.');
    expect(text).toContain('Height is 180px; expected 360px.');
    expect(text).toContain('Frame rate is 15 fps; expected 30 fps.');
    expect(text).toContain('Decoded 15 frame(s); expected 30.');
    expect(text).toContain('Duration is 1000 ms; expected 2000 ms.');
  });

  it('fails a duration that is more than one frame off', () => {
    const report = verifyMediaOutput(fixtures.mp4, { fps: 15, durationMs: 900 });
    expect(report.ok).toBe(false);
    expect(report.codec).toBe('h264');
    expect(report.issues).toContain('Duration is 1000 ms; expected 900 ms.');
  });

  it('detects a real timestamp gap between decoded frames', () => {
    const report = verifyMediaOutput(fixtures.gap, { format: 'mp4', fps: 15 });
    expect(report.ok).toBe(false);
    expect(report.gaps.length).toBeGreaterThanOrEqual(1);
    expect(report.gaps[0]?.atMs).toBeGreaterThan(400);
    expect(report.gaps[0]?.atMs).toBeLessThan(600);
    expect(report.gaps[0]?.gapMs).toBeGreaterThan(400);
    expect(report.maxGapMs).toBeGreaterThan(400);
    expect(report.issues.join('\n')).toMatch(/frame gap/);
  });

  it('rejects a still image that is not a Journey video output', () => {
    const report = verifyMediaOutput(fixtures.still);
    expect(report.ok).toBe(false);
    expect(report.container).toBe('png_pipe');
    expect(report.issues.join('\n')).toContain('not a Journey video output');
  });

  it('verifies WebM and GIF exports at their own cadence', () => {
    for (const [format, file] of [
      ['webm', fixtures.webm],
      ['gif', fixtures.gif],
    ] as const) {
      const report = verifyMediaOutput(file, {
        format,
        width: 320,
        height: 180,
        fps: 15,
        frames: 15,
        durationMs: 1_000,
      });
      expect(report.issues, `${format}: ${report.issues.join('; ')}`).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.frames).toBe(15);
      expect(report.decodeOk).toBe(true);
    }
  }, 60_000);

  it('reports an unreadable file instead of throwing', () => {
    const garbage = join(directory, 'not-a-video.mp4');
    writeFileSync(garbage, 'not a video');
    const report = verifyMediaOutput(garbage);
    expect(report.ok).toBe(false);
    expect(report.container).toBeNull();
    expect(report.frames).toBe(0);
    expect(report.decodeOk).toBe(false);
    expect(report.issues[0]).toMatch(/FFprobe could not read the file/);
  });

  it('fails a truncated export', () => {
    const truncated = join(directory, 'truncated.mp4');
    const bytes = readFileSync(fixtures.mp4);
    writeFileSync(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.6)));
    const report = verifyMediaOutput(truncated, { format: 'mp4', frames: 15 });
    expect(report.ok).toBe(false);
    expect(report.issues.length).toBeGreaterThan(0);
    expect(report.decodeError ?? '').not.toContain('matches no streams');
  });

  it('throws for a missing file', () => {
    expect(() => verifyMediaOutput(join(directory, 'missing.mp4'))).toThrow(/Media file not found/);
  });
});
