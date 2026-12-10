import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exportRun } from './index.js';

/**
 * Run artifacts are untrusted input: frames.json must not be able to point the
 * compositor at a file outside the run directory, and timeline bounds must not
 * be able to turn an export into an unbounded render.
 */
describe('export containment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journey-replay-'));
  const validTimeline = { viewport: { width: 1_920, height: 1_080 }, endedAtMs: 1_000, events: [] };

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const makeRun = (name: string, timeline: unknown, frames: unknown): string => {
    const runDir = join(directory, name);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'timeline.json'), JSON.stringify(timeline));
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
    return runDir;
  };

  it('refuses a frame entry that leaves the run directory', async () => {
    writeFileSync(join(directory, 'secret.jpg'), 'outside');
    const runDir = makeRun('traversal', validTimeline, [{ file: '../secret.jpg', tMs: 0 }]);
    await expect(exportRun(runDir)).rejects.toThrow(/plain file name/);
  });

  it('refuses an unbounded timeline duration', async () => {
    const runDir = makeRun('unbounded', { ...validTimeline, endedAtMs: 1e15 }, [
      { file: '00001.jpg', tMs: 0 },
    ]);
    await expect(exportRun(runDir)).rejects.toThrow(/endedAtMs/);
  });
});
