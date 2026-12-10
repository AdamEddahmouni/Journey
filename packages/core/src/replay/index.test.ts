import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exportRun } from './index.js';

/**
 * Run artifacts are untrusted input: frames.json must not be able to point the
 * compositor at a file outside the run directory.
 */
describe('export containment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journey-replay-'));

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('refuses a frame entry that leaves the run directory', async () => {
    const runDir = join(directory, 'run');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(directory, 'secret.jpg'), 'outside');
    writeFileSync(join(runDir, 'timeline.json'), JSON.stringify({ events: [] }));
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify([{ file: '../secret.jpg', tMs: 0 }]));
    await expect(exportRun(runDir)).rejects.toThrow(/plain file name/);
  });
});
