import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compositionFingerprint,
  duplicateClip,
  exportComposition,
  moveClip,
  parseComposition,
  readComposition,
  removeClip,
  resolveComposition,
  splitClip,
  writeComposition,
  type Composition,
} from './index.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const directory = mkdtempSync(join(tmpdir(), 'journey-compose-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A run directory as the recorder leaves it: real JPEG frames and a timeline. */
function makeRun(name: string): string {
  const runDir = join(directory, name);
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const frames = [0, 200, 400].map((tMs, index) => {
    const canvas = createCanvas(1_920, 1_080);
    const context = canvas.getContext('2d');
    context.fillStyle = '#101820';
    context.fillRect(0, 0, 1_920, 1_080);
    context.fillStyle = ['#e4572e', '#17bebb', '#ffc914'][index]!;
    context.fillRect(200 + index * 300, 300, 400, 300);
    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(framesDir, file), canvas.toBuffer('image/jpeg', 90));
    return { file, tMs, presentedAtMs: tMs, width: 1_920, height: 1_080 };
  });
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 600,
      events: [{ type: 'click', tMs: 300, x: 400, y: 400, label: 'Save' }],
    }),
  );
  return runDir;
}

const composition = (clips: Composition['clips']): Composition => ({
  schemaVersion: 2,
  name: 'Prototype',
  stage: { width: 640, height: 360, fps: 10 },
  theme: 'dark',
  clips,
});

describe('composition documents', () => {
  it('round-trips through a file and rejects invalid ranges', () => {
    const runDir = makeRun('run-roundtrip');
    const path = join(directory, 'composition.json');
    const document = composition([
      { kind: 'card', id: 'intro', card: { title: 'Intro', durationMs: 500 } },
      { kind: 'run', id: 'demo', runDir, inMs: 100, outMs: 500 },
    ]);
    writeComposition(document, path);
    expect(readComposition(path)).toEqual(document);

    expect(() =>
      parseComposition(composition([{ kind: 'run', id: 'bad', runDir, inMs: 500, outMs: 500 }])),
    ).toThrow(/greater than inMs/);
    expect(() =>
      parseComposition(
        composition([
          { kind: 'card', id: 'same', card: { title: 'One' } },
          { kind: 'card', id: 'same', card: { title: 'Two' } },
        ]),
      ),
    ).toThrow(/Duplicate/);
  });

  it('trims by half-open ranges and overlaps a transition', () => {
    const runDir = makeRun('run-trim');
    const { clips, durationMs } = resolveComposition(
      composition([
        { kind: 'run', id: 'first', runDir, inMs: 100, outMs: 500 },
        {
          kind: 'run',
          id: 'second',
          runDir,
          inMs: 300,
          outMs: 700,
          transition: { kind: 'fade', durationMs: 150 },
        },
        { kind: 'card', id: 'end', card: { title: 'End', durationMs: 300 } },
      ]),
      process.cwd(),
    );
    expect(clips.map((clip) => [clip.startMs, clip.endMs])).toEqual([
      [0, 400],
      [250, 650],
      [650, 950],
    ]);
    // 400 + 400 + 300 - 150 = 950.
    expect(durationMs).toBe(950);
  });

  it('edits non-destructively: duplicate, move, remove and split', () => {
    const runDir = makeRun('run-edit');
    const original = composition([
      { kind: 'card', id: 'intro', card: { title: 'Intro', durationMs: 500 } },
      { kind: 'run', id: 'demo', runDir, inMs: 0, outMs: 400 },
      { kind: 'card', id: 'outro', card: { title: 'Outro', durationMs: 300 } },
    ]);

    const duplicated = duplicateClip(original, 'demo', 'demo-2');
    expect(duplicated.clips.map((clip) => clip.id)).toEqual(['intro', 'demo', 'demo-2', 'outro']);
    expect(original.clips).toHaveLength(3);

    const moved = moveClip(duplicated, 'outro', 0);
    expect(moved.clips.map((clip) => clip.id)).toEqual(['outro', 'intro', 'demo', 'demo-2']);
    expect(removeClip(moved, 'intro').clips.map((clip) => clip.id)).toEqual([
      'outro',
      'demo',
      'demo-2',
    ]);

    const split = splitClip(moved, 'demo', 200, 'demo-b', process.cwd());
    expect(split.clips.map((clip) => clip.id)).toEqual([
      'outro',
      'intro',
      'demo',
      'demo-b',
      'demo-2',
    ]);
    const { clips } = resolveComposition(split, process.cwd());
    expect(clips[2]!.sourceInMs).toBe(0);
    expect(clips[2]!.sourceOutMs).toBe(200);
    expect(clips[3]!.sourceInMs).toBe(200);
    expect(clips[3]!.sourceOutMs).toBe(400);
    expect(() => splitClip(moved, 'demo', 900, 'bad', process.cwd())).toThrow(/outside/);
    expect(() => splitClip(moved, 'outro', 10, 'bad')).toThrow(/card/);
    expect(() => moveClip(moved, 'demo', Number.NaN)).toThrow(/Invalid clip index/);
  });

  it('fingerprints the document and every source frame byte', () => {
    const runDir = makeRun('run-fingerprint');
    const document = composition([{ kind: 'run', id: 'demo', runDir }]);
    const first = compositionFingerprint(document);
    expect(compositionFingerprint(document)).toBe(first);

    const trimmed = composition([{ kind: 'run', id: 'demo', runDir, outMs: 400 }]);
    expect(compositionFingerprint(trimmed)).not.toBe(first);

    const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
    }>;
    const file = join(runDir, 'frames', frames[0]!.file);
    const bytes = readFileSync(file);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 0xff;
    writeFileSync(file, changed);
    expect(compositionFingerprint(document)).not.toBe(first);
    writeFileSync(file, bytes);

    // Frame timing drives which frame is shown even when every byte matches.
    const framesPath = join(runDir, 'frames.json');
    const originalFrames = readFileSync(framesPath, 'utf8');
    writeFileSync(
      framesPath,
      JSON.stringify(
        frames.map((frame, index) => ({ ...frame, presentedAtMs: frame.tMs + index })),
      ),
    );
    expect(compositionFingerprint(document)).not.toBe(first);
    writeFileSync(framesPath, originalFrames);
  });

  it('names a missing asset instead of rendering a shorter composition', () => {
    const runDir = makeRun('run-missing');
    const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
    }>;
    rmSync(join(runDir, 'frames', frames[0]!.file));
    expect(() =>
      resolveComposition(composition([{ kind: 'run', id: 'broken', runDir }]), process.cwd()),
    ).toThrow(/Missing composition asset/);
  });
});

describe.skipIf(!hasFfmpeg)('composition export', () => {
  it('composes a run and a card with a fade deterministically', async () => {
    const runDir = makeRun('run-export');
    const document = composition([
      { kind: 'run', id: 'demo', runDir, inMs: 0, outMs: 400 },
      {
        kind: 'card',
        id: 'outro',
        card: { title: 'Thanks', subtitle: 'Journey', durationMs: 400 },
        transition: { kind: 'fade', durationMs: 100 },
      },
    ]);
    const first = join(directory, 'first.mp4');
    const second = join(directory, 'second.mp4');
    const result = await exportComposition(document, { outputPath: first });
    await exportComposition(document, { outputPath: second });
    // 400 + 400 - 100 = 700 ms at 10 fps = 7 frames.
    expect(result.frames).toBe(7);
    expect(result.durationMs).toBe(700);
    expect(readFileSync(second)).toEqual(readFileSync(first));
  }, 120_000);
});
