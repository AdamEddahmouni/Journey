import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, describe, expect, it } from 'vitest';
import { exportComposition, resolveComposition, type Composition } from '../compose/index.js';
import { composeVideo } from './compositor.js';

/**
 * Filesystem-sink coverage for untrusted frame descriptors. The helper regex
 * rejects traversal before path resolution; these tests exercise the real
 * compositor and composition export sinks, including canonical symlink paths.
 */
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const directory = mkdtempSync(join(tmpdir(), 'journey-frame-containment-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

let runCounter = 0;

function jpeg(color = '#101820'): Buffer {
  const canvas = createCanvas(64, 36);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, 64, 36);
  return canvas.toBuffer('image/jpeg', 90);
}

function makeRun(files: string[] = ['00001.jpg']): string {
  runCounter += 1;
  const runDir = join(directory, `run-${runCounter}`);
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  files.forEach((file, index) => {
    writeFileSync(join(framesDir, file), jpeg(index % 2 === 0 ? '#101820' : '#e4572e'));
  });
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify(
      files.map((file, index) => ({
        file,
        tMs: index * 100,
        presentedAtMs: index * 100,
        width: 640,
        height: 360,
      })),
    ),
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width: 640, height: 360 },
      endedAtMs: 200,
      events: [{ type: 'navigate', tMs: 0 }],
    }),
  );
  return runDir;
}

const timeline = {
  viewport: { width: 640, height: 360 },
  endedAtMs: 200,
  events: [{ type: 'navigate' as const, tMs: 0 }],
};

const frame = (file: string) => ({
  file,
  tMs: 0,
  presentedAtMs: 0,
  width: 640,
  height: 360,
});

const composeRun = (runDir: string, file: string, outputName = 'output.mp4') =>
  composeVideo({
    runDir,
    frames: [frame(file)],
    timeline,
    outputPath: join(runDir, outputName),
    stage: { width: 640, height: 360 },
    fps: 5,
  });

const runComposition = (runDir: string): Composition => ({
  schemaVersion: 2,
  name: 'Containment',
  stage: { width: 640, height: 360, fps: 5 },
  theme: 'dark',
  clips: [{ kind: 'run', id: 'demo', runDir, inMs: 0, outMs: 200 }],
});

describe.skipIf(!hasFfmpeg)('frame containment at filesystem sinks', () => {
  it.each([
    '../secret.jpg',
    '..\\secret.jpg',
    'nested/frame.jpg',
    'nested\\frame.jpg',
    '/etc/passwd',
    'C:secret.jpg',
    '\\\\server\\share\\frame.jpg',
    'frame..jpg',
    '.hidden.jpg',
    '',
  ])('rejects unsafe frame name %j at the compositor sink', async (file) => {
    const runDir = makeRun();
    await expect(composeRun(runDir, file)).rejects.toThrow(/Unsafe frame file name/);
    expect(existsSync(join(runDir, 'output.mp4'))).toBe(false);
  });

  it('composes a valid frame through the hardened compositor sink', async () => {
    const runDir = makeRun();
    const result = await composeRun(runDir, '00001.jpg', 'valid.mp4');
    expect(result.width).toBe(640);
    expect(result.height).toBe(360);
    expect(result.renderedFrames).toBeGreaterThan(0);
    expect(existsSync(join(runDir, 'valid.mp4'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a symlink that escapes the compositor frames directory',
    async () => {
      const runDir = makeRun();
      const outside = join(directory, 'outside.jpg');
      writeFileSync(outside, jpeg('#00aaff'));
      symlinkSync(outside, join(runDir, 'frames', 'escape.jpg'));
      await expect(composeRun(runDir, 'escape.jpg', 'escaped.mp4')).rejects.toThrow(
        /escapes the frames directory/,
      );
      expect(existsSync(join(runDir, 'escaped.mp4'))).toBe(false);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'allows a symlink that stays inside the compositor frames directory',
    async () => {
      const runDir = makeRun();
      symlinkSync('00001.jpg', join(runDir, 'frames', 'alias.jpg'));
      const result = await composeRun(runDir, 'alias.jpg', 'alias.mp4');
      expect(result.renderedFrames).toBeGreaterThan(0);
      expect(existsSync(join(runDir, 'alias.mp4'))).toBe(true);
    },
  );

  it.each(['../secret.jpg', '..\\secret.jpg', 'nested/frame.jpg', 'C:secret.jpg'])(
    'rejects malformed manifest frame name %j before composition export',
    (file) => {
      const runDir = makeRun();
      writeFileSync(
        join(runDir, 'frames.json'),
        JSON.stringify([{ file, tMs: 0, presentedAtMs: 0, width: 640, height: 360 }]),
      );
      expect(() => resolveComposition(runComposition(runDir))).toThrow(/frames\.json is invalid/);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'rejects a symlink that escapes the composition export sink',
    async () => {
      const runDir = makeRun();
      const outside = join(directory, 'outside-compose.jpg');
      writeFileSync(outside, jpeg('#00aaff'));
      symlinkSync(outside, join(runDir, 'frames', 'escape.jpg'));
      writeFileSync(
        join(runDir, 'frames.json'),
        JSON.stringify([{ file: 'escape.jpg', tMs: 0, presentedAtMs: 0, width: 640, height: 360 }]),
      );
      await expect(
        exportComposition(runComposition(runDir), {
          outputPath: join(runDir, 'escaped-compose.mp4'),
        }),
      ).rejects.toThrow(/escapes the frames directory/);
      expect(existsSync(join(runDir, 'escaped-compose.mp4'))).toBe(false);
    },
  );

  it('still exports a valid composition through the hardened sink', async () => {
    const runDir = makeRun();
    const result = await exportComposition(runComposition(runDir), {
      outputPath: join(runDir, 'valid-compose.mp4'),
    });
    expect(result.frames).toBeGreaterThan(0);
    expect(existsSync(join(runDir, 'valid-compose.mp4'))).toBe(true);
  });
});
