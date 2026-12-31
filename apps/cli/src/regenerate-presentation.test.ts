import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectSchema } from '@journey/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeRun, TEST_PRESENTATION } from '../../../packages/core/src/drift/test-helpers.js';
import { CliUsageError } from './ci.js';
import { createProgram } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-regenerate-presentation-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

async function run(args: string[]): Promise<void> {
  await createProgram({ exitOverride: true }).parseAsync(['node', 'journey', ...args]);
}

function loggedJson<T>(spy: ReturnType<typeof vi.spyOn>): T {
  for (const call of spy.mock.calls) {
    const first = call[0];
    if (typeof first === 'string' && first.trimStart().startsWith('{')) {
      return JSON.parse(first) as T;
    }
  }
  throw new Error('No JSON document was printed.');
}

const steps = [
  { id: 'step-001', action: 'navigate' as const, url: 'http://app.test/' },
  { id: 'step-002', action: 'wait' as const, durationMs: 400 },
];

function sourceFixture(
  dir: string,
  name = 'source-run',
): {
  runDir: string;
  projectFile: string;
  outDir: string;
} {
  const runDir = join(dir, name);
  makeRun(runDir, {
    steps,
    events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/' }],
    endedAtMs: 600,
    frames: [
      { file: '001.png', tMs: 100, presentedAtMs: 100, paint: [10, 20, 30] },
      { file: '002.png', tMs: 400, presentedAtMs: 400, paint: [30, 40, 50] },
    ],
    presentation: TEST_PRESENTATION,
  });
  const source = projectSchema.parse(
    JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8')),
  );
  const edited = projectSchema.parse({
    ...source,
    presentation: {
      ...source.presentation,
      theme: 'light',
      stage: { background: 'grid', radius: 16 },
      cursor: 'dot',
      elements: [
        { id: 'title-cli', kind: 'title', text: 'CLI presentation', fromMs: 0, durationMs: 500 },
      ],
      brand: { name: 'Journey', accent: '#38bdf8' },
    },
  });
  const projectFile = join(dir, 'edited.journey.json');
  writeFileSync(projectFile, `${JSON.stringify(edited, null, 2)}\n`);
  return { runDir, projectFile, outDir: join(dir, 'regenerated') };
}

describe('journey regenerate-presentation CLI', () => {
  it('rejects a missing run and an unsupported format as usage errors', async () => {
    const dir = tempDir();
    const { runDir, projectFile, outDir } = sourceFixture(dir);
    await expect(
      run([
        'regenerate-presentation',
        join(dir, 'missing'),
        '--project',
        projectFile,
        '--out',
        outDir,
      ]),
    ).rejects.toBeInstanceOf(CliUsageError);
    await expect(
      run([
        'regenerate-presentation',
        runDir,
        '--project',
        projectFile,
        '--out',
        outDir,
        '--format',
        'avi',
      ]),
    ).rejects.toBeInstanceOf(CliUsageError);
    expect(existsSync(outDir)).toBe(false);
  });

  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

  it.skipIf(!hasFfmpeg)(
    'renders without a browser and emits the documented result and CI envelope',
    async () => {
      const dir = tempDir();
      const { runDir, projectFile, outDir } = sourceFixture(dir);
      const sourceTimeline = readFileSync(join(runDir, 'timeline.json'));
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await run([
        'regenerate-presentation',
        runDir,
        '--project',
        projectFile,
        '--out',
        outDir,
        '--quality',
        'draft',
        '--json',
      ]);
      const result = loggedJson<{
        mode: string;
        runDir: string;
        videoPath: string;
        sourceRunId: string;
        reusedFrames: number;
        provenancePath: string;
      }>(log);
      expect(process.exitCode).toBe(0);
      expect(result).toMatchObject({
        mode: 'presentation-only',
        runDir: outDir,
        videoPath: join(outDir, 'demo.mp4'),
        sourceRunId: 'source-run',
        reusedFrames: 2,
        provenancePath: join(outDir, 'presentation-regeneration.json'),
      });
      expect(existsSync(join(outDir, 'demo.mp4'))).toBe(true);
      expect(existsSync(join(outDir, 'presentation-regeneration.json'))).toBe(true);
      expect(readFileSync(join(outDir, 'timeline.json')).equals(sourceTimeline)).toBe(true);
      expect(existsSync(join(outDir, '.journey-cache'))).toBe(false);

      const chunks: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);
      log.mockClear();
      await run([
        '--ci',
        'regenerate-presentation',
        runDir,
        '--project',
        projectFile,
        '--out',
        outDir,
        '--replace',
        '--quality',
        'draft',
      ]);
      expect(process.exitCode).toBe(0);
      const document = JSON.parse(chunks.join('')) as {
        command: string;
        ok: boolean;
        exitCode: number;
        result: { mode: string; reusedFrames: number; videoPath: string };
      };
      expect(document).toMatchObject({
        command: 'regenerate-presentation',
        ok: true,
        exitCode: 0,
        result: {
          mode: 'presentation-only',
          reusedFrames: 2,
          videoPath: join(outDir, 'demo.mp4'),
        },
      });
    },
    60_000,
  );
});
