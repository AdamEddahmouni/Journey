import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pruneRunClips } from './clips.js';

describe('clip retention rules', () => {
  let directory: string;
  let runsDir: string;
  const nowMs = Date.UTC(2026, 11, 31, 12, 0, 0, 0);

  const makeRun = (id: string, mainName: string): string => {
    const runDir = join(runsDir, id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, mainName), 'main video');
    writeFileSync(join(runDir, 'run.json'), '{"lastExport":{"format":"mp4"}}');
    return runDir;
  };

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-clips-'));
    runsDir = join(directory, 'runs');
    mkdirSync(runsDir, { recursive: true });
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('keeps the newest dated clips and never touches the main video or manifest', () => {
    const id = 'newest-rule';
    // The main video has a clip-style timestamped name and must still be safe.
    const mainName = 'clip-2026-12-31T11-00-00-000.mp4';
    const runDir = makeRun(id, mainName);
    const keepTwo = ['clip-2026-12-31T10-00-00-000.mp4', 'clip-2026-12-30T10-00-00-000.webm'];
    const removeTwo = ['clip-2026-12-29T10-00-00-000.gif', 'clip-2026-12-28T10-00-00-000.mp4'];
    for (const name of [...keepTwo, ...removeTwo]) {
      writeFileSync(join(runDir, name), `bytes of ${name}`);
    }
    writeFileSync(join(runDir, 'clip-manual.mp4'), 'manual clip without a timestamp');
    writeFileSync(join(runDir, 'clip-2026-02-30T00-00-00-000.mp4'), 'invalid date');
    writeFileSync(join(runDir, 'clip-notes.txt'), 'not a clip');
    writeFileSync(join(runDir, 'export-2026-12-27T00-00-00-000.mp4'), 'other export');
    mkdirSync(join(runDir, 'clip-folder.mp4'));
    const mainPath = realpathSync(join(runDir, mainName));
    symlinkSync(mainPath, join(runDir, 'clip-2026-12-30T12-00-00-000.mp4'), 'file');
    const manifestBefore = readFileSync(join(runDir, 'run.json'), 'utf8');

    const result = pruneRunClips(runsDir, id, mainPath, { mode: 'newest', keep: 2 }, nowMs);
    const removedBytes =
      Buffer.byteLength(`bytes of ${removeTwo[0]}`) + Buffer.byteLength(`bytes of ${removeTwo[1]}`);
    expect(result).toEqual({
      removed: 2,
      bytes: removedBytes,
      failed: 0,
      removedFiles: removeTwo,
    });
    for (const name of keepTwo) expect(existsSync(join(runDir, name))).toBe(true);
    for (const name of removeTwo) expect(existsSync(join(runDir, name))).toBe(false);
    expect(readFileSync(join(runDir, mainName), 'utf8')).toBe('main video');
    expect(existsSync(join(runDir, 'clip-manual.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-2026-02-30T00-00-00-000.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-2026-12-30T12-00-00-000.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'export-2026-12-27T00-00-00-000.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-folder.mp4'))).toBe(true);
    expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestBefore);

    // Keeping more clips than exist removes nothing.
    expect(pruneRunClips(runsDir, id, mainPath, { mode: 'newest', keep: 10 }, nowMs)).toEqual({
      removed: 0,
      bytes: 0,
      failed: 0,
      removedFiles: [],
    });
  });

  it('keeps clips newer than the day limit and removes only older dated clips', () => {
    const id = 'days-rule';
    const mainName = 'demo.mp4';
    const runDir = makeRun(id, mainName);
    const kept = [
      'clip-2026-12-24T12-00-00-000Z.webm', // exactly at the 7-day cutoff
      'clip-2026-12-24T12-00-00-001Z.mp4', // one millisecond newer
      'clip-manual.mp4',
    ];
    const removed = [
      'clip-2026-12-24T11-59-59-999.mp4', // one millisecond older
      'clip-2026-12-01T00-00-00-000.gif',
    ];
    for (const name of [...kept, ...removed]) {
      writeFileSync(join(runDir, name), `bytes of ${name}`);
    }
    const manifestBefore = readFileSync(join(runDir, 'run.json'), 'utf8');
    const result = pruneRunClips(
      runsDir,
      id,
      realpathSync(join(runDir, mainName)),
      { mode: 'days', days: 7 },
      nowMs,
    );
    const removedBytes =
      Buffer.byteLength(`bytes of ${removed[0]}`) + Buffer.byteLength(`bytes of ${removed[1]}`);
    expect(result.removed).toBe(2);
    expect(result.bytes).toBe(removedBytes);
    expect(result.failed).toBe(0);
    expect([...result.removedFiles].sort()).toEqual([...removed].sort());
    for (const name of kept) expect(existsSync(join(runDir, name))).toBe(true);
    for (const name of removed) expect(existsSync(join(runDir, name))).toBe(false);
    expect(readFileSync(join(runDir, mainName), 'utf8')).toBe('main video');
    expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestBefore);
  });

  it('reports nothing for a missing run', () => {
    expect(pruneRunClips(runsDir, 'missing', null, { mode: 'newest', keep: 1 }, nowMs)).toEqual({
      removed: 0,
      bytes: 0,
      failed: 0,
      removedFiles: [],
    });
  });
});
