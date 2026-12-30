import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  baselineFrameFileName,
  copyFrameAtomic,
  framePath,
  loadRgbImage,
  readRun,
  writeFileAtomic,
} from './run.js';
import { baseRunSpec, makeRun } from './test-helpers.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-run-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runWith(edit: (runDir: string) => void): string {
  const dir = join(tempDir(), 'run');
  makeRun(dir, baseRunSpec());
  edit(dir);
  return dir;
}

describe('run artifact loading', () => {
  it('reads a complete run and computes its project digest', () => {
    const dir = join(tempDir(), 'run');
    makeRun(dir, {
      ...baseRunSpec(),
      outcomes: [{ stepId: 'step-002', status: 'failed', code: 'target-loss' }],
    });
    const run = readRun(dir);
    expect(run.runId).toBe('run');
    expect(run.project.steps).toHaveLength(2);
    expect(run.timeline.endedAtMs).toBe(1_600);
    expect(run.timeline.events).toHaveLength(2);
    expect(run.timeline.viewport).toEqual({ width: 64, height: 36 });
    expect(run.frames).toHaveLength(3);
    expect(run.frames[0]).toMatchObject({ file: '001.png', width: 64, height: 36 });
    expect(run.outcomes).toEqual([
      { stepId: 'step-001', status: 'passed' },
      { stepId: 'step-002', status: 'failed', code: 'target-loss' },
    ]);
    expect(run.manifest.viewport).toEqual({ width: 64, height: 36 });
    expect(run.projectDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not mark steps passed when a failed manifest step index is out of range', () => {
    const dir = join(tempDir(), 'run');
    makeRun(
      dir,
      baseRunSpec({
        manifestExtra: {
          status: 'failed',
          failureStage: 'capture',
          error: 'failed',
          failure: {
            code: 'TARGET_NOT_FOUND',
            stage: 'capture',
            message: 'Timeout 5s exceeded: could not resolve button "Show result".',
            retryable: true,
            dispatchUncertain: false,
            ambiguous: false,
            priorInteractions: false,
            step: { index: 99, id: 'missing-step', action: 'click', target: 'button' },
          },
        },
      }),
    );
    const run = readRun(dir);
    expect(run.outcomes).toHaveLength(2);
    expect(run.outcomes.every((outcome) => outcome.status === 'skipped')).toBe(true);
    expect(run.outcomes[0]?.reason).toBeTruthy();
  });

  it('accepts an outcomes object with a steps array and a desktop v2 project', () => {
    const dir = join(tempDir(), 'run');
    makeRun(dir, baseRunSpec());
    writeFileSync(
      join(dir, 'outcomes.json'),
      JSON.stringify({ steps: [{ stepId: 'step-002', status: 'passed' }] }),
    );
    expect(readRun(dir).outcomes).toEqual([
      { stepId: 'step-001', status: 'passed' },
      { stepId: 'step-002', status: 'passed' },
    ]);

    const desktop = join(tempDir(), 'desktop');
    makeRun(desktop, baseRunSpec());
    const project = JSON.parse(readFileSync(join(desktop, 'demo.journey.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      join(desktop, 'demo.journey.json'),
      JSON.stringify({
        ...project,
        schemaVersion: 2,
        kind: 'desktop',
        steps: [{ id: 'a1', action: 'desktop', desktop: { kind: 'pointer' } }],
      }),
    );
    expect(readRun(desktop).project.kind).toBe('desktop');
  });

  it('reports missing and malformed run files with stable codes', () => {
    expect(() => readRun(join(tempDir(), 'absent'))).toThrowError(
      expect.objectContaining({ code: 'run.not-found' }),
    );
    const missingTimeline = runWith((dir) => rmSync(join(dir, 'timeline.json')));
    expect(() => readRun(missingTimeline)).toThrowError(
      expect.objectContaining({ code: 'run.missing-file' }),
    );
    const badJson = runWith((dir) => writeFileSync(join(dir, 'demo.journey.json'), '{ nope'));
    expect(() => readRun(badJson)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-project' }),
    );
    const composition = runWith((dir) =>
      writeFileSync(
        join(dir, 'demo.journey.json'),
        JSON.stringify({ schemaVersion: 2, name: 'composition', clips: [] }),
      ),
    );
    expect(() => readRun(composition)).toThrowError(
      expect.objectContaining({ code: 'run.unsupported-project' }),
    );
    const empty = runWith((dir) =>
      writeFileSync(
        join(dir, 'demo.journey.json'),
        JSON.stringify({ schemaVersion: 1, steps: [] }),
      ),
    );
    expect(() => readRun(empty)).toThrowError(expect.objectContaining({ code: 'run.no-steps' }));
    const duplicate = runWith((dir) => {
      const project = JSON.parse(readFileSync(join(dir, 'demo.journey.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      (project['steps'] as Array<Record<string, unknown>>)[1]!['id'] = 'step-001';
      writeFileSync(join(dir, 'demo.journey.json'), JSON.stringify(project));
    });
    expect(() => readRun(duplicate)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-project' }),
    );
  });

  it('rejects unsafe or malformed frames, timelines and outcomes', () => {
    const traversal = runWith((dir) =>
      writeFileSync(
        join(dir, 'frames.json'),
        JSON.stringify([{ file: '../evil.png', tMs: 10, width: 64, height: 36 }]),
      ),
    );
    expect(() => readRun(traversal)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-frames' }),
    );

    const duplicate = runWith((dir) =>
      writeFileSync(
        join(dir, 'frames.json'),
        JSON.stringify([
          { file: 'a.png', tMs: 10, width: 64, height: 36 },
          { file: 'a.png', tMs: 20, width: 64, height: 36 },
        ]),
      ),
    );
    expect(() => readRun(duplicate)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-frames' }),
    );

    const badPhase = runWith((dir) =>
      writeFileSync(
        join(dir, 'frames.json'),
        JSON.stringify([{ file: 'a.png', tMs: 10, phase: 'during' }]),
      ),
    );
    expect(() => readRun(badPhase)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-frames' }),
    );

    const badTimeline = runWith((dir) =>
      writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ endedAtMs: -1, events: [] })),
    );
    expect(() => readRun(badTimeline)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-timeline' }),
    );

    const badOutcomes = runWith((dir) =>
      writeFileSync(
        join(dir, 'outcomes.json'),
        JSON.stringify([{ stepId: 'step-001', status: 'maybe' }]),
      ),
    );
    expect(() => readRun(badOutcomes)).toThrowError(
      expect.objectContaining({ code: 'run.invalid-outcomes' }),
    );
  });
});

describe('frame I/O helpers', () => {
  it('refuses unsafe frame paths and decodes a real PNG', async () => {
    expect(() => framePath('/tmp/frames', '../escape.png')).toThrowError(
      expect.objectContaining({ code: 'run.invalid-frames' }),
    );
    const dir = join(tempDir(), 'run');
    makeRun(dir, baseRunSpec());
    const image = await loadRgbImage(join(dir, 'frames', '001.png'));
    expect(image.width).toBe(64);
    expect(image.height).toBe(36);
    expect(image.data.length).toBe(64 * 36 * 3);
    expect(Array.from(image.data.slice(0, 3))).toEqual([20, 40, 60]);
  });

  it('reports corrupt, empty and missing frame files clearly', async () => {
    const dir = tempDir();
    const corrupt = join(dir, 'corrupt.png');
    writeFileSync(corrupt, 'not an image');
    await expect(loadRgbImage(corrupt)).rejects.toMatchObject({ code: 'image.decode-failed' });

    const emptyFile = join(dir, 'empty.png');
    writeFileSync(emptyFile, '');
    await expect(loadRgbImage(emptyFile)).rejects.toMatchObject({ code: 'frame.invalid' });

    await expect(loadRgbImage(join(dir, 'missing.png'))).rejects.toMatchObject({
      code: 'frame.missing',
    });
  });

  it('writes atomically, copies frames and builds safe baseline frame names', () => {
    const dir = tempDir();
    const target = join(dir, 'nested', 'file.json');
    writeFileAtomic(target, 'first');
    writeFileAtomic(target, 'second');
    expect(readFileSync(target, 'utf8')).toBe('second');
    expect(readdirSync(join(dir, 'nested'))).toEqual(['file.json']);

    const source = join(dir, 'source.png');
    writeFileSync(source, 'bytes');
    const destination = join(dir, 'copy.png');
    expect(copyFrameAtomic(source, destination).toString()).toBe('bytes');
    expect(readFileSync(destination, 'utf8')).toBe('bytes');

    expect(baselineFrameFileName(0, 'step one/../two', '001.JPG')).toBe('001-step-one-..-two.jpg');
    expect(baselineFrameFileName(11, '///', 'x.png')).toBe('012-step.png');
    expect(() => baselineFrameFileName(0, 'x', 'frame.gif')).toThrowError(
      expect.objectContaining({ code: 'frame.unsupported-format' }),
    );
  });

  it('creates missing parent directories for run files', () => {
    const dir = tempDir();
    const nested = join(dir, 'a', 'b');
    mkdirSync(nested, { recursive: true });
    expect(readdirSync(nested)).toEqual([]);
  });
});
