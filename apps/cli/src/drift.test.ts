import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkChromium } from '@journey/core';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyError,
  CliUsageError,
  createRuntime,
  type CliOutcome,
  type CliRuntime,
} from './ci.js';
import { parseDriftConfig, registerDriftCommand, runDriftCommand } from './drift.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const hasChromium = checkChromium().ok;
const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  process.exitCode = 0;
  vi.restoreAllMocks();
});

type Rgb = [number, number, number];
const RED: Rgb = [220, 20, 20];
const GREEN: Rgb = [20, 200, 20];
const BLUE: Rgb = [20, 20, 220];
const width = 64;
const height = 48;

function writePpm(path: string, color: Rgb): void {
  const pixels = Buffer.alloc(width * height * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
  }
  writeFileSync(path, Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]));
}

function writeRun(root: string, colors: [Rgb, Rgb]): string {
  const runDir = join(root, 'run');
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  writePpm(join(framesDir, '00001.ppm'), colors[0]);
  writePpm(join(framesDir, '00002.ppm'), colors[1]);
  const viewport = { width, height };
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: '00001.ppm', tMs: 0, presentedAtMs: 0, ...viewport },
      { file: '00002.ppm', tMs: 500, presentedAtMs: 500, ...viewport },
    ]),
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport,
      endedAtMs: 1_000,
      events: [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
        { type: 'wait', tMs: 100, durationMs: 900 },
      ],
    }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Drift CLI Fixture',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1_920, height: 1_080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        { id: 'step-002', action: 'wait', durationMs: 1_000 },
      ],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'run',
      createdAt: '2027-01-01T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 2,
      viewport,
    }),
  );
  return runDir;
}

function recordingRuntime(): {
  runtime: CliRuntime;
  reports: Array<{ command: string; outcome: CliOutcome }>;
  logs: string[];
} {
  const reports: Array<{ command: string; outcome: CliOutcome }> = [];
  const logs: string[] = [];
  return {
    runtime: {
      ci: false,
      interactive: false,
      info: (message) => logs.push(message),
      progress: () => {},
      report: (command, outcome) => reports.push({ command, outcome }),
    },
    reports,
    logs,
  };
}

describe('journey drift CLI options', () => {
  it('uses documented defaults and validates bounds', () => {
    expect(parseDriftConfig({})).toEqual({
      threshold: 0.005,
      maxChangedFrames: 0,
      samples: 12,
      maxImages: 5,
    });
    expect(
      parseDriftConfig({ threshold: '0.25', maxChangedFrames: '2', samples: '4', maxImages: '0' }),
    ).toEqual({
      threshold: 0.25,
      maxChangedFrames: 2,
      samples: 4,
      maxImages: 0,
    });
    expect(() => parseDriftConfig({ threshold: '-0.1' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ threshold: '2' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ samples: '1' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ samples: '61' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ samples: '2.5' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ maxChangedFrames: '-1' })).toThrow(CliUsageError);
    expect(() => parseDriftConfig({ maxImages: '21' })).toThrow(CliUsageError);
  });

  it('rejects invalid option combinations and missing paths as usage errors', async () => {
    const root = tempDir();
    const { runtime } = recordingRuntime();
    const run = writeRun(join(root, 'run-root'), [RED, GREEN]);
    await expect(runDriftCommand(runtime, undefined, {})).rejects.toThrow(CliUsageError);
    await expect(
      runDriftCommand(runtime, undefined, {
        saveBaseline: join(root, 'b'),
        baseline: join(root, 'x'),
      }),
    ).rejects.toThrow(/either --save-baseline or --baseline/);
    await expect(
      runDriftCommand(runtime, undefined, { saveBaseline: join(root, 'b') }),
    ).rejects.toThrow(/needs a project file or --run/);
    await expect(
      runDriftCommand(runtime, undefined, { baseline: join(root, 'missing'), run }),
    ).rejects.toThrow(/Baseline directory not found/);
    await runDriftCommand(runtime, undefined, {
      saveBaseline: join(root, 'b'),
      run,
    });
    await expect(
      runDriftCommand(runtime, undefined, {
        baseline: join(root, 'b'),
        run: join(root, 'missing-run'),
      }),
    ).rejects.toThrow(/Run directory not found/);
    const badProject = join(root, 'bad.json');
    writeFileSync(badProject, '{not json');
    await expect(
      runDriftCommand(runtime, badProject, { saveBaseline: join(root, 'b') }),
    ).rejects.toThrow(/not valid JSON/);
  });

  it('saves a baseline from an existing run through the registered command', async () => {
    const root = tempDir();
    const run = writeRun(join(root, 'run-root'), [RED, GREEN]);
    const baseline = join(root, 'baseline');
    const { runtime, reports } = recordingRuntime();
    const program = new Command();
    registerDriftCommand(program, runtime);
    await program.parseAsync([
      'node',
      'journey',
      'drift',
      '--save-baseline',
      baseline,
      '--run',
      run,
    ]);
    expect(existsSync(join(baseline, 'baseline.json'))).toBe(true);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.command).toBe('drift');
    expect(reports[0]!.outcome.ok).toBe(true);
    const result = reports[0]!.outcome.ok
      ? (reports[0]!.outcome.result as { mode: string; baseline: string })
      : undefined;
    expect(result?.mode).toBe('baseline');
    expect(result?.baseline).toBe(baseline);

    await expect(
      program.parseAsync(['node', 'journey', 'drift', '--save-baseline', baseline, '--run', run]),
    ).rejects.toThrow(CliUsageError);
  });
});

describe.skipIf(!hasFfmpeg)('journey drift comparison with FFmpeg', () => {
  it('fails with exit code 1 on drift, passes on a match and writes --json output', async () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), [RED, GREEN]);
    const baseline = join(root, 'baseline');
    const { runtime: saveRuntime } = recordingRuntime();
    await runDriftCommand(saveRuntime, undefined, { saveBaseline: baseline, run: baselineRun });

    const matchingRun = writeRun(join(root, 'match-src'), [RED, GREEN]);
    const realRuntime = createRuntime(() => false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runDriftCommand(realRuntime, undefined, {
      baseline,
      run: matchingRun,
      out: join(root, 'report-match'),
      maxImages: '0',
      samples: '4',
    });
    expect(process.exitCode).toBe(0);

    const changedRun = writeRun(join(root, 'changed-src'), [RED, BLUE]);
    await runDriftCommand(realRuntime, undefined, {
      baseline,
      run: changedRun,
      out: join(root, 'report-drift'),
      maxImages: '1',
      samples: '4',
    });
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(root, 'report-drift', 'drift-report.json'))).toBe(true);
    expect(existsSync(join(root, 'report-drift', 'diff-001.png'))).toBe(true);
    const report = JSON.parse(
      readFileSync(join(root, 'report-drift', 'drift-report.json'), 'utf8'),
    ) as { drifted: boolean; changedFrames: number };
    expect(report.drifted).toBe(true);
    expect(report.changedFrames).toBeGreaterThan(0);

    // --json in human mode prints the report, and the runtime still records
    // the generic drift error so the process exits 1.
    log.mockClear();
    const { runtime: jsonRuntime, reports } = recordingRuntime();
    await runDriftCommand(jsonRuntime, undefined, {
      baseline,
      run: changedRun,
      out: join(root, 'report-json'),
      maxImages: '0',
      samples: '4',
      json: true,
    });
    const printed = JSON.parse(log.mock.calls.flat().join('\n')) as { drifted: boolean };
    expect(printed.drifted).toBe(true);
    expect(reports[0]!.outcome.ok).toBe(false);
    if (!reports[0]!.outcome.ok) {
      expect(classifyError(reports[0]!.outcome.error).exitCode).toBe(1);
    }
  });
});

describe.skipIf(!hasChromium)('journey drift baseline recording', () => {
  it('records a project with recordProject and saves the baseline', async () => {
    const server = createServer((_request, response) => {
      response
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<!doctype html><html><body style="background:#fafafa"><h1>Drift</h1></body></html>');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Server did not bind.');
    const root = tempDir();
    const projectPath = join(root, 'project.journey.json');
    writeFileSync(
      projectPath,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Recorded Drift Fixture',
        target: { url: `http://127.0.0.1:${address.port}` },
        presentation: { width: 1_280, height: 720, fps: 30, theme: 'light', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: `http://127.0.0.1:${address.port}` },
          { id: 'step-002', action: 'wait', durationMs: 400 },
        ],
      }),
    );
    const baseline = join(root, 'baseline');
    const { runtime, reports } = recordingRuntime();
    await runDriftCommand(runtime, projectPath, { saveBaseline: baseline });
    expect(existsSync(join(baseline, 'baseline.json'))).toBe(true);
    expect(existsSync(join(baseline, 'run', 'frames.json'))).toBe(true);
    expect(reports[0]!.outcome.ok).toBe(true);
  }, 60_000);
});
