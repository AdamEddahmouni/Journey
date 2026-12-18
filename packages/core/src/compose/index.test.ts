import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, describe, expect, it } from 'vitest';
import {
  exportComposition,
  parseComposition,
  readComposition,
  resolveComposition,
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
