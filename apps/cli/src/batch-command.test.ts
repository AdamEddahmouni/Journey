import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from './index.js';

/**
 * CLI contract for `journey batch`: validation errors are usage errors, a
 * valid spec exports stored frames end to end, --json prints only the
 * manifest, and --resume skips completed outputs on the second run.
 */
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
// The canvas package belongs to @journey/core; resolve it from there instead
// of adding a dependency to the CLI package just for this fixture.
const requireFromCore = createRequire(
  new URL('../../../packages/core/package.json', import.meta.url),
);
const { createCanvas } = requireFromCore('@napi-rs/canvas') as {
  createCanvas: (
    width: number,
    height: number,
  ) => {
    getContext: (type: '2d') => {
      fillStyle: string;
      font: string;
      fillRect: (x: number, y: number, width: number, height: number) => void;
      fillText: (text: string, x: number, y: number) => void;
    };
    toBuffer: (mime: 'image/jpeg', quality?: number) => Buffer;
  };
};

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-batch-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

function makeSmallRun(runDir: string): void {
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const frames = [0, 100].map((tMs, index) => {
    const canvas = createCanvas(640, 360);
    const context = canvas.getContext('2d');
    context.fillStyle = index === 0 ? '#0f172a' : '#334155';
    context.fillRect(0, 0, 640, 360);
    context.fillStyle = '#f8fafc';
    context.font = '600 24px sans-serif';
    context.fillText(`Frame ${index + 1}`, 48, 64);
    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(runDir, 'frames', file), canvas.toBuffer('image/jpeg', 88));
    return { file, tMs: tMs + 5, presentedAtMs: tMs, width: 640, height: 360 };
  });
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width: 640, height: 360 },
      endedAtMs: 150,
      events: [{ type: 'navigate', tMs: 0, url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Batch CLI test',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'batch-cli',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: frames.length,
      viewport: { width: 640, height: 360 },
    }),
  );
}

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('journey batch CLI', () => {
  it('rejects a missing spec, bad concurrency and invalid spec as usage errors', async () => {
    const dir = tempDir();
    await expect(run(['batch', join(dir, 'missing.json')])).rejects.toThrow(/Batch spec not found/);
    const specPath = join(dir, 'spec.json');
    writeFileSync(specPath, '{}');
    await expect(run(['batch', specPath, '--jobs', '5'])).rejects.toThrow(
      /--jobs must be an integer between 1 and 4/,
    );
    await expect(run(['batch', specPath])).rejects.toThrow(/Invalid batch spec/);
  });

  it('exports a stored run with --json and resumes it on the second run', async () => {
    if (!hasFfmpeg) return;
    const dir = tempDir();
    makeSmallRun(join(dir, 'run'));
    const specPath = join(dir, 'batch.json');
    writeFileSync(
      specPath,
      JSON.stringify({
        schemaVersion: 1,
        outputDir: 'out',
        jobs: [
          {
            id: 'demo',
            runDir: 'run',
            outputs: [{ name: 'landscape', format: 'mp4', quality: 'draft', fps: 10 }],
          },
        ],
      }),
    );
    const manifestPath = join(dir, 'out', 'manifest.json');
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout += `${args.map(String).join(' ')}\n`;
    });
    await run(['batch', specPath, '--json']);
    log.mockRestore();
    const manifest = JSON.parse(stdout) as {
      status: string;
      completedOutputs: number;
      jobs: Array<{ id: string; outputs: Array<{ status: string; resumed: boolean }> }>;
    };
    expect(manifest.status).toBe('completed');
    expect(manifest.completedOutputs).toBe(1);
    expect(manifest.jobs[0]?.id).toBe('demo');
    expect(manifest.jobs[0]?.outputs[0]?.status).toBe('completed');
    expect(manifest.jobs[0]?.outputs[0]?.resumed).toBe(false);
    const outputPath = join(dir, 'out', 'demo-landscape.mp4');
    expect(existsSync(outputPath)).toBe(true);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ status: 'completed' });

    // Second run with --resume prints only the manifest and reuses the output.
    stdout = '';
    const log2 = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout += `${args.map(String).join(' ')}\n`;
    });
    await run(['batch', specPath, '--resume', '--json']);
    log2.mockRestore();
    const resumed = JSON.parse(stdout) as typeof manifest;
    expect(resumed.status).toBe('completed');
    expect(resumed.jobs[0]?.outputs[0]?.resumed).toBe(true);
  }, 60_000);

  it('uses presentation variant export defaults and lets explicit flags win', async () => {
    if (!hasFfmpeg) return;
    const dir = tempDir();
    const runDir = join(dir, 'run');
    makeSmallRun(runDir);
    let stdout = '';
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      });
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout += `${args.map(String).join(' ')}\n`;
    });
    try {
      // release-fast declares draft quality; no --quality flag is given.
      await run([
        '--ci',
        'export',
        runDir,
        '--presentation-variant',
        'release-fast',
        '-o',
        join(dir, 'variant.mp4'),
      ]);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
    const fromVariant = JSON.parse(stdout) as {
      result: {
        format: string;
        quality: string;
        presentationVariant: { id: string; width: number; height: number };
      };
    };
    expect(fromVariant.result.format).toBe('mp4');
    expect(fromVariant.result.quality).toBe('draft');
    expect(fromVariant.result.presentationVariant.id).toBe('release-fast');

    // An explicit --quality override stays authoritative over the preset.
    stdout = '';
    const writeAgain = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      });
    const logAgain = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout += `${args.map(String).join(' ')}\n`;
    });
    try {
      await run([
        '--ci',
        'export',
        runDir,
        '--presentation-variant',
        'release-fast',
        '--quality',
        'high',
        '--no-cache',
        '-o',
        join(dir, 'explicit.mp4'),
      ]);
    } finally {
      writeAgain.mockRestore();
      logAgain.mockRestore();
    }
    const explicit = JSON.parse(stdout) as { result: { quality: string } };
    expect(explicit.result.quality).toBe('high');
  }, 90_000);
});
