import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliUsageError, type CliRuntime } from './ci.js';
import { registerShareCommand } from './share.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-share-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function makeRun(root: string): string {
  const runDir = join(root, 'run');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'demo.mp4'), 'fake video');
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'cli-run',
      createdAt: '2027-01-01T00:00:00.000Z',
      status: 'completed',
      project: 'demo.journey.json',
      video: 'demo.mp4',
      durationMs: 1_000,
      frames: 0,
      viewport: { width: 1280, height: 720 },
    }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'CLI share fixture',
      target: { url: 'https://example.test/' },
      presentation: {
        width: 1280,
        height: 720,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [{ id: 's1', action: 'navigate', url: 'https://example.test/' }],
    }),
  );
  return runDir;
}

function fakeRuntime(ci = false): CliRuntime & {
  info: ReturnType<typeof vi.fn>;
  report: ReturnType<typeof vi.fn>;
} {
  return {
    ci,
    interactive: false,
    info: vi.fn(),
    progress: vi.fn(),
    report: vi.fn(),
  };
}

function makeProgram(runtime: CliRuntime): Command {
  const program = new Command().name('journey').exitOverride();
  registerShareCommand(program, runtime);
  return program;
}

describe('journey share', () => {
  it('exports a share bundle and reports the result', async () => {
    const root = tempDir();
    const runDir = makeRun(root);
    const out = join(root, 'shared');
    const runtime = fakeRuntime();
    await makeProgram(runtime).parseAsync([
      'node',
      'journey',
      'share',
      runDir,
      '-o',
      out,
      '--title',
      'CLI demo',
    ]);
    expect(runtime.report).toHaveBeenCalledWith(
      'share',
      expect.objectContaining({
        ok: true,
        result: expect.objectContaining({
          title: 'CLI demo',
          videoFile: 'video.mp4',
          outputDir: out,
        }),
      }),
    );
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('<h1>CLI demo</h1>');
    const messages = runtime.info.mock.calls.map((call) => String(call[0])).join('\n');
    expect(messages).toContain('Static player:');
    expect(messages).toContain('nothing was uploaded');
  });

  it('prints the JSON report for --json outside CI mode', async () => {
    const root = tempDir();
    const runDir = makeRun(root);
    const out = join(root, 'shared-json');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const runtime = fakeRuntime();
    await makeProgram(runtime).parseAsync([
      'node',
      'journey',
      'share',
      runDir,
      '-o',
      out,
      '--json',
    ]);
    const printed = JSON.parse(String(log.mock.calls[0]?.[0])) as {
      title: string;
      embedSnippet: string;
    };
    expect(printed.title).toBe('CLI share fixture');
    expect(printed.embedSnippet).toContain('iframe');
  });

  it('rejects a missing run directory with a usage error', async () => {
    const runtime = fakeRuntime();
    await expect(
      makeProgram(runtime).parseAsync([
        'node',
        'journey',
        'share',
        join(tempDir(), 'missing'),
        '-o',
        join(tempDir(), 'out'),
      ]),
    ).rejects.toThrow(CliUsageError);
    expect(runtime.report).not.toHaveBeenCalled();
  });

  it('rejects an invalid run through a usage error and leaves no report', async () => {
    const root = tempDir();
    const badRun = join(root, 'empty');
    mkdirSync(badRun);
    const runtime = fakeRuntime();
    await expect(
      makeProgram(runtime).parseAsync([
        'node',
        'journey',
        'share',
        badRun,
        '-o',
        join(root, 'out'),
      ]),
    ).rejects.toThrow(/missing run\.json/);
    expect(runtime.report).not.toHaveBeenCalled();
  });
});
