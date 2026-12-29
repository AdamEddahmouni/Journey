import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-captions-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

function makeRun(root: string): string {
  const runDir = join(root, 'run');
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'CLI captions',
      target: { url: 'https://example.test/' },
      presentation: {
        width: 1280,
        height: 720,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
        elements: [
          { id: 'cap', kind: 'caption', text: 'Export me', fromMs: 1_000, durationMs: 2_000 },
        ],
      },
      steps: [{ id: 's1', action: 'navigate', url: 'https://example.test/' }],
    }),
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      startedAtMs: 0,
      endedAtMs: 4_000,
      viewport: { width: 1280, height: 720 },
      events: [],
    }),
  );
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: 'f1.png', tMs: 0 },
      { file: 'f1.png', tMs: 4_000 },
    ]),
  );
  return runDir;
}

describe('journey captions', () => {
  it('writes a WebVTT sidecar and prints the output', async () => {
    const root = tempDir();
    const runDir = makeRun(root);
    const output = join(root, 'cues.vtt');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node',
      'journey',
      'captions',
      runDir,
      '--format',
      'vtt',
      '-o',
      output,
    ]);
    expect(readFileSync(output, 'utf8')).toBe(
      'WEBVTT\n\ncap\n00:00:01.000 --> 00:00:03.000\nExport me\n',
    );
    expect(log.mock.calls.flat().join('\n')).toContain('Wrote 1 caption cue(s)');
  });

  it('rejects an unknown format before reading the run', async () => {
    await expect(
      createProgram().parseAsync(['node', 'journey', 'captions', 'missing', '--format', 'ass']),
    ).rejects.toThrow(/Unsupported caption format "ass"/);
  });
});
