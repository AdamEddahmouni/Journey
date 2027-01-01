import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { checkChromium } from '@journey/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CliUsageError, EXIT_CODES } from './ci.js';
import { createProgram, runCli } from './index.js';
import { parseProjectMappings } from './orchestrate/playback.js';

/**
 * `journey orchestrate` CLI contract tests: real PTY terminal steps through
 * the core runner, the PTY adapter and the redactor, live progress, local
 * playback of browser and desktop projects, browser attach, and the saved run
 * report. Studio only reviews documents and never runs them.
 */

const CHILD_SCRIPT = `
const readline = require('node:readline');
const fs = require('node:fs');
if (process.env.JOURNEY_ORCH_PID_FILE) {
  fs.writeFileSync(process.env.JOURNEY_ORCH_PID_FILE, String(process.pid));
}
const secret = process.env.JOURNEY_ORCH_SECRET;
process.stdout.write('READY-MARKER\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line === 'secret') {
    process.stdout.write('token=ghp_' + 'OrchTest1234567890' + '\\n');
    return;
  }
  if (line === 'envsecret') {
    process.stdout.write('envsecret=' + (secret || 'none') + '\\n');
    return;
  }
  if (line === 'color') {
    process.stdout.write('\\x1b[31mCOLOR-OUTPUT\\x1b[0m\\n');
    return;
  }
  process.stdout.write('GOT:' + line + '\\n');
});
`;

const BUILT_CLI = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const PROVIDER_SECRET = 'ghp_OrchTest1234567890';
const DECLARED_SECRET = 'orch-declared-secret-42';
const ALLOWED_COMMANDS = ['secret', 'envsecret', 'color'];
const PRESENTATION = { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' };
const PAUSED_STEP = { strategy: 'role', role: 'button', name: 'Start' };
const FRAME_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAAACXBIWXMAAAABAAAAAQBPJcTWAAACpklEQVR4nO3OQQkAQRAEsfEvejkP/SkOAhGQu3vAb/UDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBm/QCY9QNg1g+AWT8AZv0AmPUDYNYPgFk/AGb9AJj1A2DWD4BZPwBGF7E0GokWfTnEAAAAAElFTkSuQmCC';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

/** A browser binary that cannot even print its version (missing libraries) cannot play. */
function chromiumRuns(): boolean {
  const chromium = checkChromium();
  if (!chromium.ok) return false;
  return spawnSync(chromium.detail, ['--version'], { stdio: 'ignore' }).status === 0;
}
const hasChromium = chromiumRuns();

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('The probe server did not expose a port.'));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForCdp(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return true;
    } catch {
      // The browser is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

interface TerminalReport {
  targetId: string;
  output: string;
  redaction: {
    counts: Record<string, number>;
    redactedStepIds: string[];
    totalRedactions: number;
  };
}

interface PlaybackReport {
  projectId: string;
  schemaVersion: number;
  video?: string;
}

interface RunReport {
  orchestrationId?: string;
  outcome: string;
  detail?: string;
  steps: Array<{
    id: string;
    type: string;
    status: string;
    detail?: string;
    policy?: { risk: string; decision: string; reasons: string[] };
  }>;
  terminals: TerminalReport[];
  playbacks: PlaybackReport[];
}

let fixtureDir = '';
let childScript = '';
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-orchestrate-'));
  dirs.push(dir);
  return dir;
}

function writeJson(dir: string, name: string, value: unknown): string {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function makeDoc(steps: unknown[], overrides: Record<string, unknown> = {}): unknown {
  return {
    schemaVersion: 1,
    kind: 'orchestration',
    id: 'cli-orchestration',
    name: 'CLI orchestration',
    createdAt: '2026-12-31T00:00:00.000Z',
    targets: [
      {
        id: 'shell',
        family: 'terminal',
        profileId: 'test-shell',
        allowCommands: ALLOWED_COMMANDS,
      },
    ],
    failurePolicy: 'stop',
    steps,
    ...overrides,
  };
}

function playbackStep(id: string, projectId: string, schemaVersion: 1 | 2): unknown {
  return { type: 'playback', id, project: { id: projectId, schemaVersion } };
}

function commandStep(id: string, command: string): unknown {
  return { type: 'terminal', id, target: 'shell', action: { operation: 'command', command } };
}

function waitStep(id: string, text: string, timeoutMs = 5000): unknown {
  return {
    type: 'terminal',
    id,
    target: 'shell',
    action: { operation: 'waitFor', text, timeoutMs },
  };
}

function writeProfile(dir: string, overrides: Record<string, unknown> = {}): string {
  return writeJson(dir, 'profile.json', {
    id: 'test-shell',
    program: process.execPath,
    args: [childScript],
    cwd: fixtureDir,
    allowUnattendedCommands: true,
    ...overrides,
  });
}

/** True when output has one live terminal line that contains the text. */
function hasLiveLine(output: string, text: string): boolean {
  return output.split('\n').some((line) => line.startsWith('  | ') && line.includes(text));
}

function browserProject(url: string, steps?: unknown[]): unknown {
  return {
    schemaVersion: 1,
    name: 'Browser playback',
    target: { url },
    presentation: PRESENTATION,
    steps: steps ?? [
      { id: 'step-001', action: 'navigate', url },
      { id: 'step-002', action: 'hover', target: PAUSED_STEP },
    ],
  };
}

function writeDesktopRun(dir: string, options: { removeFrame?: boolean } = {}): string {
  const runDir = join(dir, 'desktop-run');
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  if (options.removeFrame !== true) {
    writeFileSync(join(runDir, 'frames', '00001.png'), Buffer.from(FRAME_PNG_BASE64, 'base64'));
  }
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 2,
      kind: 'desktop',
      name: 'Desktop playback',
      target: { platform: 'windows', viewport: { width: 320, height: 200 } },
      presentation: { width: 640, height: 360, fps: 8, theme: 'dark', motion: 'none' },
      steps: [
        {
          id: 'step-001',
          action: 'desktop',
          atMs: 0,
          desktop: {
            kind: 'pointer',
            id: 'a1',
            gesture: { type: 'move', point: { x: 10, y: 10 } },
          },
        },
      ],
    }),
  );
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([{ file: '00001.png', tMs: 0, presentedAtMs: 0 }]),
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({ viewport: { width: 320, height: 200 }, endedAtMs: 300, events: [] }),
  );
  return runDir;
}

/** Run a non-CI invocation in-process and capture its stdout, stderr and exit code. */
async function run(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  process.exitCode = 0;
  let stdout = '';
  let stderr = '';
  const write = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
  const errWrite = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
    stdout += `${parts.map(String).join(' ')}\n`;
  });
  try {
    await createProgram().parseAsync(['node', 'journey', ...args]);
  } finally {
    log.mockRestore();
    errWrite.mockRestore();
    write.mockRestore();
  }
  return { exitCode: process.exitCode ?? 0, stdout, stderr };
}

/**
 * Run a non-CI invocation with a stdin that looks like a terminal, answer the
 * confirmation prompt once, and capture the prompt, logs and stream output.
 */
async function runInteractive(
  args: string[],
  answer: string,
): Promise<{
  exitCode: number;
  stdout: string;
  prompted: boolean;
  stdinListenersAtReport: number | undefined;
}> {
  process.exitCode = 0;
  const stdin = new PassThrough();
  Object.defineProperty(stdin, 'isTTY', { value: true });
  const stdinSpy = vi
    .spyOn(process, 'stdin', 'get')
    .mockReturnValue(stdin as unknown as typeof process.stdin);
  let stdout = '';
  let prompted = false;
  let stdinListenersAtReport: number | undefined;
  const write = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      stdout += text;
      if (!prompted && text.includes('Allow terminal')) {
        prompted = true;
        stdin.write(answer);
      }
      return true;
    });
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
    const text = parts.map(String).join(' ');
    stdout += `${text}\n`;
    if (stdinListenersAtReport === undefined && text.startsWith('Orchestration ')) {
      stdinListenersAtReport = stdin.listenerCount('data');
    }
  });
  try {
    await createProgram().parseAsync(['node', 'journey', ...args]);
  } finally {
    log.mockRestore();
    write.mockRestore();
    stdinSpy.mockRestore();
  }
  return { exitCode: process.exitCode ?? 0, stdout, prompted, stdinListenersAtReport };
}

/** Run one `journey --ci ...` invocation and capture exactly what stdout got. */
async function runCi(
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  process.exitCode = 0;
  let stdout = '';
  let stderr = '';
  const write = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
  const errWrite = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
  const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    stderr += `${parts.map(String).join(' ')}\n`;
  });
  try {
    await runCli(['node', 'journey', '--ci', ...args]);
  } finally {
    error.mockRestore();
    errWrite.mockRestore();
    write.mockRestore();
  }
  return { exitCode: process.exitCode ?? 0, stdout, stderr };
}

beforeAll(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), 'journey-orchestrate-fixture-'));
  childScript = join(fixtureDir, 'child.cjs');
  writeFileSync(childScript, CHILD_SCRIPT, 'utf8');
});

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  process.exitCode = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(() => {
  rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('journey orchestrate', () => {
  it('runs terminal steps through the runner, PTY adapter and redactor', async () => {
    vi.stubEnv('JOURNEY_ORCH_SECRET', DECLARED_SECRET);
    const dir = tempDir();
    const profile = writeProfile(dir, { secretEnv: ['JOURNEY_ORCH_SECRET'] });
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        commandStep('cmd-secret', 'secret'),
        waitStep('wait-secret', 'token='),
        commandStep('cmd-env', 'envsecret'),
        waitStep('wait-env', 'envsecret='),
      ]),
    );

    const result = await run(['orchestrate', doc, '--profile', profile, '--json']);

    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as RunReport;
    expect(report.outcome).toBe('completed');
    expect(report.steps.map((step) => step.status)).toEqual([
      'executed',
      'executed',
      'executed',
      'executed',
    ]);
    expect(report.steps[0]?.policy).toMatchObject({
      decision: 'allow',
      risk: 'consequential',
    });
    expect(report.playbacks).toEqual([]);
    expect(report.terminals).toHaveLength(1);
    const terminal = report.terminals[0]!;
    expect(terminal.targetId).toBe('shell');
    expect(terminal.output).toContain('READY-MARKER');
    expect(terminal.output).toContain('token=');
    expect(terminal.output).toContain('envsecret=');
    expect(terminal.output).not.toContain(PROVIDER_SECRET);
    expect(terminal.output).not.toContain(DECLARED_SECRET);
    expect(terminal.redaction.counts['provider-key']).toBeGreaterThanOrEqual(1);
    expect(terminal.redaction.counts['declared-secret']).toBeGreaterThanOrEqual(1);
    expect(terminal.redaction.redactedStepIds).toContain('cmd-secret');
    expect(terminal.redaction.redactedStepIds).toContain('cmd-env');
    expect(terminal.redaction.redactedStepIds).not.toContain('wait-secret');
    expect(result.stdout).not.toContain(PROVIDER_SECRET);
    expect(result.stdout).not.toContain(DECLARED_SECRET);
    // --json keeps stdout machine-readable; live lines go to stderr.
    expect(result.stderr).toContain('step cmd-secret (terminal)');
    expect(hasLiveLine(result.stderr, 'READY-MARKER')).toBe(true);
  }, 20_000);

  it('streams step lines and redacted output while the run is still going', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        waitStep('wait-ready', 'READY-MARKER'),
        waitStep('wait-missing', 'NEVER-ARRIVES', 2000),
      ]),
    );
    process.exitCode = 0;
    let stdout = '';
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      });
    const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
      stdout += `${parts.map(String).join(' ')}\n`;
    });
    let settled = false;
    const pending = createProgram()
      .parseAsync(['node', 'journey', 'orchestrate', doc, '--profile', profile])
      .then(() => {
        settled = true;
      });
    try {
      const deadline = Date.now() + 10_000;
      while (
        !settled &&
        !(hasLiveLine(stdout, 'READY-MARKER') && stdout.includes('step wait-missing (terminal)')) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // The slow waitFor step is still running: output arrived live, not at run end.
      expect(settled).toBe(false);
      expect(stdout).toContain('step wait-ready (terminal)');
      expect(hasLiveLine(stdout, 'READY-MARKER')).toBe(true);
      expect(stdout).toContain('step wait-missing (terminal)');
      await pending;
    } finally {
      log.mockRestore();
      write.mockRestore();
    }
    expect(process.exitCode).toBe(EXIT_CODES.runtime);
    expect(stdout).toContain('Orchestration cli-orchestration: failed');
  }, 20_000);

  it('stops the run on its SIGINT handler and cleans up the terminal', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        waitStep('wait-ready', 'READY-MARKER'),
        waitStep('wait-forever', 'NEVER-ARRIVES', 10_000),
      ]),
    );
    process.exitCode = 0;
    let stdout = '';
    let stderr = '';
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      });
    const errWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      });
    const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
      stdout += `${parts.map(String).join(' ')}\n`;
    });
    const sigintBefore = new Set(process.listeners('SIGINT'));
    const sigtermBefore = new Set(process.listeners('SIGTERM'));
    let settled = false;
    const pending = createProgram()
      .parseAsync(['node', 'journey', 'orchestrate', doc, '--profile', profile, '--json'])
      .then(() => {
        settled = true;
      });
    try {
      const deadline = Date.now() + 10_000;
      while (
        !settled &&
        !stderr.includes('step wait-forever (terminal)') &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(stderr).toContain('step wait-forever (terminal)');
      const addedSigint = process
        .listeners('SIGINT')
        .find((listener) => !sigintBefore.has(listener));
      const addedSigterm = process
        .listeners('SIGTERM')
        .find((listener) => !sigtermBefore.has(listener));
      expect(addedSigint).toBeTypeOf('function');
      expect(addedSigterm).toBeTypeOf('function');
      // Invoke the command's SIGINT listener directly so the test does not
      // trigger the test runner's own process signal handlers.
      (addedSigint as (() => void) | undefined)?.();
      await pending;
    } finally {
      log.mockRestore();
      errWrite.mockRestore();
      write.mockRestore();
    }
    expect(settled).toBe(true);
    expect(process.listeners('SIGINT').filter((listener) => !sigintBefore.has(listener))).toEqual(
      [],
    );
    expect(process.listeners('SIGTERM').filter((listener) => !sigtermBefore.has(listener))).toEqual(
      [],
    );
    expect(process.exitCode).toBe(EXIT_CODES.runtime);
    const report = JSON.parse(stdout) as RunReport & { cleanupFailed?: boolean };
    expect(report.outcome).toBe('stopped');
    expect(report.detail).toBe('Stopped during step "wait-forever".');
    expect(report.cleanupFailed).toBeUndefined();
    expect(report.steps).toMatchObject([
      { id: 'wait-ready', status: 'executed' },
      { id: 'wait-forever', status: 'cancelled' },
    ]);
    expect(report.terminals).toHaveLength(1);
    expect(report.terminals[0]?.output).toContain('READY-MARKER');
  }, 20_000);

  // `pnpm verify` and CI build first, so the built CLI exists there; a bare test
  // run without a build skips this test.
  it.skipIf(process.platform === 'win32' || !existsSync(BUILT_CLI))(
    'stops the built CLI on a real SIGINT signal and leaves no PTY child running',
    async () => {
      const dir = tempDir();
      const pidFile = join(dir, 'child.pid');
      const profile = writeProfile(dir, { env: { JOURNEY_ORCH_PID_FILE: pidFile } });
      const doc = writeJson(
        dir,
        'orchestration.json',
        makeDoc([
          waitStep('wait-ready', 'READY-MARKER'),
          waitStep('wait-forever', 'NEVER-ARRIVES', 10_000),
        ]),
      );
      const child = spawn(
        process.execPath,
        [BUILT_CLI, 'orchestrate', doc, '--profile', profile, '--json'],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve) => child.once('exit', (code, signal) => resolve({ code, signal })),
      );
      const killTimer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      try {
        const deadline = Date.now() + 10_000;
        while (!stderr.includes('step wait-forever (terminal)') && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(stderr).toContain('step wait-forever (terminal)');
        expect(child.kill('SIGINT')).toBe(true);
        const { code, signal } = await exited;
        expect(signal).toBeNull();
        expect(code).toBe(EXIT_CODES.runtime);
      } finally {
        clearTimeout(killTimer);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await exited;
        }
      }
      const report = JSON.parse(stdout) as RunReport & { cleanupFailed?: boolean };
      expect(report.outcome).toBe('stopped');
      expect(report.detail).toBe('Stopped during step "wait-forever".');
      expect(report.cleanupFailed).toBeUndefined();
      expect(report.steps).toMatchObject([
        { id: 'wait-ready', status: 'executed' },
        { id: 'wait-forever', status: 'cancelled' },
      ]);
      expect(report.terminals).toHaveLength(1);
      expect(report.terminals[0]?.output).toContain('READY-MARKER');
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(Number.isInteger(pid)).toBe(true);
      expect(await waitForProcessExit(pid, 2_000)).toBe(true);
    },
    20_000,
  );

  it('escapes terminal control sequences in live and summary output', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-color', 'color'), waitStep('wait-color', 'COLOR-OUTPUT')]),
    );

    const result = await run(['orchestrate', doc, '--profile', profile]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('step cmd-color (terminal)');
    expect(hasLiveLine(result.stdout, 'COLOR-OUTPUT')).toBe(true);
    expect(result.stdout).toContain('\\x1b[31m');
    // ConPTY on Windows emits its own control sequences and can split the
    // child's ANSI and text across lines; POSIX PTYs keep the write together.
    if (process.platform !== 'win32') {
      expect(result.stdout).toContain('  | \\x1b[31mCOLOR-OUTPUT\\x1b[0m');
    }
    expect(result.stdout).toContain('Orchestration cli-orchestration: completed');
    expect(result.stdout).toContain('executed   cmd-color  terminal');
    expect(result.stdout).toContain('Terminal shell (redacted output):');
    const summary = result.stdout.slice(result.stdout.indexOf('Terminal shell (redacted output):'));
    expect(summary).toContain('COLOR-OUTPUT');
    expect(summary).toContain('\\x1b[31m');
    if (process.platform !== 'win32') {
      expect(summary).toContain('\\x1b[31mCOLOR-OUTPUT\\x1b[0m');
    }
    expect(result.stdout).not.toContain('\u001b');
    expect(result.stdout).toContain('Redactions: 0');
  }, 20_000);

  it('writes one CI document for an unattended allowlisted command with a profile opt-in', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-secret', 'secret'), waitStep('wait-secret', 'token=')]),
    );

    const invocation = await runCi(['orchestrate', doc, '--profile', profile, '--json']);

    expect(invocation.exitCode).toBe(EXIT_CODES.success);
    const envelope = JSON.parse(invocation.stdout) as {
      command: string;
      ok: boolean;
      exitCode: number;
      result: RunReport;
    };
    expect(envelope).toMatchObject({ command: 'orchestrate', ok: true, exitCode: 0 });
    expect(envelope.result.outcome).toBe('completed');
    const terminal = envelope.result.terminals[0];
    expect(terminal?.output).not.toContain(PROVIDER_SECRET);
    expect(terminal?.redaction.counts['provider-key']).toBeGreaterThanOrEqual(1);
    expect(invocation.stdout).not.toContain(PROVIDER_SECRET);
  }, 20_000);

  it('refuses an unattended command without a profile opt-in as a policy safety failure', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir, { allowUnattendedCommands: false });
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-secret', 'secret')]),
    );

    const invocation = await runCi(['orchestrate', doc, '--profile', profile]);

    expect(invocation.exitCode).toBe(EXIT_CODES.safety);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      exitCode: number;
      error: { kind: string; message: string };
      result: RunReport;
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.safety,
      error: { kind: 'safety' },
    });
    expect(envelope.error.message).toBe(
      'Step "cmd-secret" was refused: the terminal profile does not allow unattended commands',
    );
    expect(envelope.result.outcome).toBe('failed');
    expect(envelope.result.steps[0]).toMatchObject({
      id: 'cmd-secret',
      status: 'refused',
      policy: { risk: 'consequential', decision: 'deny' },
    });
    // Policy runs before the adapter is created, so no PTY starts.
    expect(envelope.result.terminals).toEqual([]);
    expect(invocation.stdout).not.toContain(PROVIDER_SECRET);
  }, 20_000);

  it('confirms consequential input when a human is present and runs it on yes', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        {
          type: 'terminal',
          id: 'type-text',
          target: 'shell',
          action: { operation: 'type', text: 'hello' },
        },
        {
          type: 'terminal',
          id: 'commit',
          target: 'shell',
          action: { operation: 'key', key: 'Enter' },
        },
        waitStep('wait-got', 'GOT:hello'),
      ]),
    );
    const result = await runInteractive(['orchestrate', doc, '--profile', profile], 'y\n');

    expect(result.prompted).toBe(true);
    expect(result.stdout).toContain('Allow terminal');
    expect(result.stdout).toContain('consequential actions need confirmation');
    expect(result.stdout).toContain('step type-text (terminal)');
    expect(result.stdout).toContain('Orchestration cli-orchestration: completed');
    expect(result.stdout).toContain('GOT:hello');
    expect(result.exitCode).toBe(EXIT_CODES.success);
    // The prompt interface is closed once answered: no readline holds stdin
    // raw while the steps run, so Ctrl+C reaches the CLI interrupt handler.
    expect(result.stdinListenersAtReport).toBe(0);
  }, 20_000);

  it('refuses consequential input when the human answers no', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        {
          type: 'terminal',
          id: 'commit',
          target: 'shell',
          action: { operation: 'key', key: 'Enter' },
        },
      ]),
    );
    const result = await runInteractive(['orchestrate', doc, '--profile', profile], 'n\n');

    expect(result.prompted).toBe(true);
    expect(result.exitCode).toBe(EXIT_CODES.runtime);
    expect(result.stdout).toContain('Orchestration cli-orchestration: failed');
    expect(result.stdout).toContain('The action was not confirmed.');
    expect(result.stdout).toContain('refused');
    expect(result.stdout).toContain('policy confirm (consequential)');
  }, 20_000);

  it('reports a missing terminal profile before starting any step', async () => {
    const dir = tempDir();
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-secret', 'secret')]),
    );

    const invocation = await runCi(['orchestrate', doc]);

    expect(invocation.exitCode).toBe(EXIT_CODES.runtime);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      error: { kind: string; message: string };
      result: RunReport;
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.runtime,
      error: {
        kind: 'runtime',
        message: 'Terminal profile "test-shell" is not available.',
      },
    });
    expect(envelope.result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(envelope.result.terminals).toEqual([]);
  });

  it('names a missing secret variable without leaking values', async () => {
    const missing = 'JOURNEY_ORCH_MISSING_SECRET_42';
    vi.stubEnv(missing, '');
    const dir = tempDir();
    const profile = writeProfile(dir, { secretEnv: [missing] });
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-env', 'envsecret')]),
    );

    const invocation = await runCi(['orchestrate', doc, '--profile', profile]);

    expect(invocation.exitCode).toBe(EXIT_CODES.runtime);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      error: { kind: string; message: string };
      result: RunReport;
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.runtime,
      error: { kind: 'runtime' },
    });
    expect(envelope.error.message).toBe(
      `Step "cmd-env" failed: Terminal secret variable "${missing}" is not set.`,
    );
    expect(envelope.result.outcome).toBe('failed');
    expect(envelope.result.steps[0]).toMatchObject({ id: 'cmd-env', status: 'failed' });
    expect(envelope.result.terminals).toHaveLength(1);
    expect(envelope.result.terminals[0]?.output).toBe('');
  }, 20_000);

  it('refuses invalid documents before running', async () => {
    const dir = tempDir();
    const invalidDoc = writeJson(
      dir,
      'invalid.json',
      makeDoc([commandStep('cmd-any', 'rm -rf /')]),
    );
    await expect(run(['orchestrate', invalidDoc])).rejects.toThrow(
      /Command is not in the target allowlist/,
    );
    await expect(run(['orchestrate', join(dir, 'missing.json')])).rejects.toThrow(
      /Orchestration document not found/,
    );
  });

  it('saves the JSON run report with --out in CI and human modes', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-env', 'envsecret'), waitStep('wait-env', 'envsecret=')]),
    );
    const ciOut = join(dir, 'nested', 'report.json');

    const invocation = await runCi(['orchestrate', doc, '--profile', profile, '--out', ciOut]);

    expect(invocation.exitCode).toBe(EXIT_CODES.success);
    expect(existsSync(ciOut)).toBe(true);
    const saved = JSON.parse(readFileSync(ciOut, 'utf8')) as RunReport;
    const envelope = JSON.parse(invocation.stdout) as { result: RunReport };
    expect(saved).toEqual(envelope.result);
    expect(saved.outcome).toBe('completed');
    expect(saved.playbacks).toEqual([]);
    expect(invocation.stdout).not.toContain('Report saved:');
    expect(invocation.stderr).toContain(`Report saved: ${ciOut}`);

    const humanOut = join(dir, 'human-report.json');
    const human = await run(['orchestrate', doc, '--profile', profile, '--out', humanOut]);
    expect(human.exitCode).toBe(EXIT_CODES.success);
    expect(human.stdout).toContain('Orchestration cli-orchestration: completed');
    expect(human.stdout).toContain(`Report saved: ${humanOut}`);
    expect(JSON.parse(readFileSync(humanOut, 'utf8'))).toMatchObject({
      orchestrationId: 'cli-orchestration',
      outcome: 'completed',
    });
  }, 20_000);

  it('rejects an unusable --out path before starting any step', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory');
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-env', 'envsecret'), waitStep('wait-env', 'envsecret=')]),
    );

    const invocation = await runCi([
      'orchestrate',
      doc,
      '--profile',
      profile,
      '--out',
      join(blocker, 'report.json'),
    ]);

    expect(invocation.exitCode).toBe(EXIT_CODES.validation);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      exitCode: number;
      error: { kind: string; message: string };
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.validation,
      error: { kind: 'validation' },
    });
    expect(envelope.error.message).toMatch(/Could not prepare the report file/);
    // No step started: there is no live step line and no report file.
    expect(invocation.stderr).not.toContain('step cmd-env');
    expect(existsSync(join(blocker, 'report.json'))).toBe(false);
  });

  it('refuses invalid profile files without echoing private values', async () => {
    const dir = tempDir();
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-secret', 'secret')]),
    );

    const malformed = join(dir, 'malformed.json');
    writeFileSync(malformed, '{"id":"test-shell","env":{"API_TOKEN":"PROFILE-LEAK-123"');
    const malformedError = await run(['orchestrate', doc, '--profile', malformed]).catch(
      (cause: unknown) => cause,
    );
    expect(malformedError).toBeInstanceOf(CliUsageError);
    expect((malformedError as Error).message).toMatch(/is not valid JSON/);
    expect((malformedError as Error).message).not.toContain('PROFILE-LEAK-123');

    const unknown = writeJson(dir, 'unknown.json', { id: 'test-shell', shell: '/bin/sh' });
    await expect(run(['orchestrate', doc, '--profile', unknown])).rejects.toThrow(
      /unknown field "shell"/,
    );

    const invalidEnv = writeJson(dir, 'bad-env.json', {
      id: 'test-shell',
      program: process.execPath,
      cwd: fixtureDir,
      env: { API_TOKEN: 123456789 },
    });
    const envError = await run(['orchestrate', doc, '--profile', invalidEnv]).catch(
      (cause: unknown) => cause,
    );
    expect(envError).toBeInstanceOf(CliUsageError);
    expect((envError as Error).message).toMatch(/invalid "env"/);
    expect((envError as Error).message).not.toContain('123456789');

    // Env names, secret names, NUL bytes and launch fields fail before launch.
    const badEnvName = writeJson(dir, 'bad-env-name.json', {
      id: 'test-shell',
      program: process.execPath,
      cwd: fixtureDir,
      env: { 'BAD-NAME': 'PROFILE-LEAK-456' },
    });
    const badEnvError = await run(['orchestrate', doc, '--profile', badEnvName]).catch(
      (cause: unknown) => cause,
    );
    expect(badEnvError).toBeInstanceOf(CliUsageError);
    expect((badEnvError as Error).message).toMatch(/has an invalid "env"/);
    expect((badEnvError as Error).message).not.toContain('PROFILE-LEAK-456');

    const badSecretName = writeJson(dir, 'bad-secret-name.json', {
      id: 'test-shell',
      program: process.execPath,
      cwd: fixtureDir,
      secretEnv: ['BAD-NAME'],
    });
    const badSecretError = await run(['orchestrate', doc, '--profile', badSecretName]).catch(
      (cause: unknown) => cause,
    );
    expect(badSecretError).toBeInstanceOf(CliUsageError);
    expect((badSecretError as Error).message).toMatch(/has an invalid "secretEnv"/);

    const nulProgram = writeJson(dir, 'nul-program.json', {
      id: 'test-shell',
      program: `${process.execPath}\u0000--flag`,
      cwd: fixtureDir,
    });
    const nulError = await run(['orchestrate', doc, '--profile', nulProgram]).catch(
      (cause: unknown) => cause,
    );
    expect(nulError).toBeInstanceOf(CliUsageError);
    expect((nulError as Error).message).toMatch(/has an invalid "program"/);

    const missingProgram = writeJson(dir, 'no-program.json', { id: 'test-shell', cwd: fixtureDir });
    await expect(run(['orchestrate', doc, '--profile', missingProgram])).rejects.toThrow(
      /needs a non-empty string "program"/,
    );

    const first = writeJson(dir, 'first.json', {
      id: 'test-shell',
      program: process.execPath,
      cwd: fixtureDir,
    });
    const second = writeJson(dir, 'second.json', {
      id: 'test-shell',
      program: process.execPath,
      cwd: fixtureDir,
    });
    await expect(
      run(['orchestrate', doc, '--profile', first, '--profile', second]),
    ).rejects.toThrow(/Duplicate terminal profile id "test-shell"/);
  });

  it('plans inputs and policy with --dry-run without playing, starting a terminal or agent-browsing', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const url = 'http://localhost:3000';
    const project = writeJson(dir, 'browser.journey.json', browserProject(url));
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc(
        [
          playbackStep('intro', 'browser-demo', 1),
          commandStep('cmd-secret', 'secret'),
          {
            type: 'browser',
            id: 'open',
            target: 'web',
            action: { action: 'navigate', url: `${url}/app` },
          },
        ],
        {
          targets: [
            {
              id: 'shell',
              family: 'terminal',
              profileId: 'test-shell',
              allowCommands: ALLOWED_COMMANDS,
            },
            { id: 'web', family: 'browser', url: `${url}/` },
          ],
        },
      ),
    );

    const invocation = await runCi([
      'orchestrate',
      doc,
      '--profile',
      profile,
      '--project',
      `browser-demo=${project}`,
      '--dry-run',
    ]);

    expect(invocation.exitCode).toBe(EXIT_CODES.success);
    const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
    expect(envelope.ok).toBe(true);
    expect(envelope.result.outcome).toBe('completed');
    expect(envelope.result.detail).toBe('Dry run: no steps were run.');
    expect(envelope.result.steps).toMatchObject([
      {
        id: 'intro',
        type: 'playback',
        status: 'skipped',
        detail: 'Dry run: would play the stored project.',
      },
      {
        id: 'cmd-secret',
        type: 'terminal',
        status: 'skipped',
        detail: 'Dry run: would run.',
        policy: { risk: 'consequential', decision: 'allow' },
      },
      {
        id: 'open',
        type: 'browser',
        status: 'skipped',
        detail: 'Dry run: would run.',
        policy: { risk: 'navigate', decision: 'allow' },
      },
    ]);
    expect(envelope.result.terminals).toEqual([]);
    expect(envelope.result.playbacks).toEqual([]);
    expect(invocation.stderr).not.toContain('step cmd-secret');
  });

  it('reports policy refusals in --dry-run mode as a safety failure without prompting', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([
        {
          type: 'terminal',
          id: 'commit',
          target: 'shell',
          action: { operation: 'key', key: 'Enter' },
        },
      ]),
    );

    const invocation = await runCi(['orchestrate', doc, '--profile', profile, '--dry-run']);

    expect(invocation.exitCode).toBe(EXIT_CODES.safety);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      error: { kind: string };
      result: RunReport;
    };
    expect(envelope).toMatchObject({ ok: false, error: { kind: 'safety' } });
    expect(envelope.result.outcome).toBe('failed');
    expect(envelope.result.steps[0]).toMatchObject({
      id: 'commit',
      status: 'refused',
      policy: { risk: 'consequential', decision: 'deny' },
    });
    expect(envelope.result.terminals).toEqual([]);
  });

  it('validates --attach mappings before any step and never echoes endpoints', async () => {
    const dir = tempDir();
    const canary = 'ghp_ATTACHCANARY1234567890';
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc(
        [
          {
            type: 'browser',
            id: 'open',
            target: 'web',
            action: { action: 'navigate', url: 'http://localhost:3000/' },
          },
        ],
        { targets: [{ id: 'web', family: 'browser', url: 'http://localhost:3000/' }] },
      ),
    );
    await expect(run(['orchestrate', doc, '--attach', 'web'])).rejects.toThrow(
      /<targetId>=<cdpEndpoint>/,
    );
    await expect(
      run(['orchestrate', doc, '--attach', 'missing=http://127.0.0.1:9222']),
    ).rejects.toThrow(/is not a browser target/);
    await expect(
      run([
        'orchestrate',
        doc,
        '--attach',
        'web=http://127.0.0.1:9222',
        '--attach',
        'web=http://127.0.0.1:9223',
      ]),
    ).rejects.toThrow(/Duplicate browser attachment for target "web"/);
    let message = '';
    try {
      await run(['orchestrate', doc, '--attach', `web=http://user:${canary}@127.0.0.1:9222`]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('Invalid browser attach endpoint for target "web"');
    expect(message).not.toContain(canary);

    const invocation = await runCi([
      'orchestrate',
      doc,
      '--attach',
      'web=http://127.0.0.1:9',
      '--dry-run',
    ]);
    expect(invocation.exitCode).toBe(EXIT_CODES.success);
    const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
    expect(envelope.ok).toBe(true);
    expect(envelope.result.steps[0]).toMatchObject({
      id: 'open',
      status: 'skipped',
      detail: 'Dry run: would run.',
    });
    expect(invocation.stdout + invocation.stderr).not.toContain('http://127.0.0.1:9');
  });

  it.skipIf(!hasChromium)(
    'attaches a browser target to a running browser through --attach and leaves it running',
    async () => {
      const dir = tempDir();
      const cdpPort = await freePort();
      const userData = mkdtempSync(join(tmpdir(), 'journey-orch-attach-'));
      const child = spawn(
        checkChromium().detail,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${userData}`,
          'about:blank',
        ],
        { stdio: 'ignore' },
      );
      const server = createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          '<!doctype html><title>Attached</title><main><h1>Attached</h1><button type="button">Ready</button></main>',
        );
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      try {
        expect(await waitForCdp(cdpPort, 15_000)).toBe(true);
        const address = server.address() as AddressInfo;
        const url = `http://127.0.0.1:${address.port}/`;
        const doc = writeJson(
          dir,
          'orchestration.json',
          makeDoc(
            [
              {
                type: 'browser',
                id: 'open',
                target: 'web',
                action: { action: 'navigate', url },
              },
              {
                type: 'browser',
                id: 'check',
                target: 'web',
                action: {
                  action: 'assert',
                  target: { strategy: 'role', role: 'heading', name: 'Attached' },
                  state: 'visible',
                  text: 'Attached',
                },
              },
            ],
            { targets: [{ id: 'web', family: 'browser', url }] },
          ),
        );
        const invocation = await runCi([
          'orchestrate',
          doc,
          '--attach',
          `web=http://127.0.0.1:${cdpPort}`,
        ]);
        expect(invocation.exitCode).toBe(EXIT_CODES.success);
        const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
        expect(envelope.ok).toBe(true);
        expect(envelope.result.steps).toMatchObject([
          { id: 'open', status: 'executed' },
          { id: 'check', status: 'executed' },
        ]);
        expect(invocation.stdout + invocation.stderr).not.toContain(`http://127.0.0.1:${cdpPort}`);
        // Cleanup disconnects; the browser the user had open stays running.
        expect(child.exitCode).toBeNull();
        const version = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
        expect(version.ok).toBe(true);
      } finally {
        if (child.exitCode === null) {
          child.kill();
          await Promise.race([
            new Promise<void>((resolve) => child.once('exit', () => resolve())),
            new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
          ]);
        }
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(userData, { recursive: true, force: true });
      }
    },
    40_000,
  );

  it.skipIf(!hasChromium)(
    'runs browser live steps through the runner, policy engine and browser adapter',
    async () => {
      const dir = tempDir();
      let requests = 0;
      const server = createServer((_request, response) => {
        requests += 1;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          '<!doctype html><title>Live</title><main><h1>Live target</h1><button type="button">Ready</button></main>',
        );
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      try {
        const { port } = server.address() as AddressInfo;
        const url = `http://127.0.0.1:${port}/`;
        const doc = writeJson(
          dir,
          'orchestration.json',
          makeDoc(
            [
              {
                type: 'browser',
                id: 'open',
                target: 'web',
                action: { action: 'navigate', url },
              },
              {
                type: 'browser',
                id: 'wait',
                target: 'web',
                action: { action: 'wait', durationMs: 0 },
              },
              {
                type: 'browser',
                id: 'check',
                target: 'web',
                action: {
                  action: 'assert',
                  target: { strategy: 'role', role: 'button', name: 'Ready' },
                  state: 'visible',
                  text: 'Ready',
                },
              },
            ],
            { targets: [{ id: 'web', family: 'browser', url }] },
          ),
        );

        const invocation = await runCi(['orchestrate', doc]);

        expect(invocation.exitCode).toBe(EXIT_CODES.success);
        const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
        expect(envelope.ok).toBe(true);
        expect(envelope.result.outcome).toBe('completed');
        expect(envelope.result.steps).toMatchObject([
          {
            id: 'open',
            type: 'browser',
            status: 'executed',
            policy: { risk: 'navigate', decision: 'allow' },
          },
          { id: 'wait', type: 'browser', status: 'executed' },
          {
            id: 'check',
            type: 'browser',
            status: 'executed',
            policy: { risk: 'observe', decision: 'allow' },
          },
        ]);
        expect(envelope.result.terminals).toEqual([]);
        expect(envelope.result.playbacks).toEqual([]);
        expect(requests).toBeGreaterThan(0);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    40_000,
  );

  it('refuses a browser playback project with consequential actions as a safety failure', async () => {
    const dir = tempDir();
    const url = 'http://localhost:3000';
    const project = writeJson(
      dir,
      'unsafe.journey.json',
      browserProject(url, [
        { id: 'step-001', action: 'navigate', url },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Send message' },
        },
      ]),
    );
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([playbackStep('intro', 'browser-demo', 1)], { targets: [] }),
    );

    const invocation = await runCi(['orchestrate', doc, '--project', `browser-demo=${project}`]);

    expect(invocation.exitCode).toBe(EXIT_CODES.safety);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      exitCode: number;
      error: { kind: string; message: string };
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.safety,
      error: { kind: 'safety' },
    });
    expect(envelope.error.message).toMatch(/consequential/i);
  });

  it.skipIf(!hasChromium)(
    'plays a schemaVersion 1 browser project through the normal preview path',
    async () => {
      const dir = tempDir();
      let requests = 0;
      const server = createServer((_request, response) => {
        requests += 1;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          '<!doctype html><title>Playback</title><main><h1>Playback target</h1><button type="button">Start</button></main>',
        );
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      try {
        const { port } = server.address() as AddressInfo;
        const url = `http://127.0.0.1:${port}/`;
        const project = writeJson(dir, 'browser.journey.json', browserProject(url));
        const doc = writeJson(
          dir,
          'orchestration.json',
          makeDoc([playbackStep('intro', 'browser-demo', 1)], { targets: [] }),
        );

        const invocation = await runCi([
          'orchestrate',
          doc,
          '--project',
          `browser-demo=${project}`,
        ]);

        expect(invocation.exitCode).toBe(EXIT_CODES.success);
        const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
        expect(envelope.ok).toBe(true);
        expect(envelope.result.outcome).toBe('completed');
        expect(envelope.result.steps).toEqual([
          { id: 'intro', type: 'playback', status: 'executed' },
        ]);
        expect(envelope.result.terminals).toEqual([]);
        expect(envelope.result.playbacks).toEqual([
          { projectId: 'browser-demo', schemaVersion: 1 },
        ]);
        expect(requests).toBeGreaterThan(0);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    30_000,
  );

  it.skipIf(!hasFfmpeg)(
    'renders a schemaVersion 2 desktop project from its stored frames without re-running desktop actions',
    async () => {
      const dir = tempDir();
      const runDir = writeDesktopRun(dir);
      const projectFile = join(runDir, 'demo.journey.json');
      const projectBefore = readFileSync(projectFile, 'utf8');
      const framesBefore = readFileSync(join(runDir, 'frames.json'), 'utf8');
      const timelineBefore = readFileSync(join(runDir, 'timeline.json'), 'utf8');
      const doc = writeJson(
        dir,
        'orchestration.json',
        makeDoc([playbackStep('intro', 'desktop-demo', 2)], { targets: [] }),
      );

      const invocation = await runCi(['orchestrate', doc, '--project', `desktop-demo=${runDir}`]);

      expect(invocation.exitCode).toBe(EXIT_CODES.success);
      const envelope = JSON.parse(invocation.stdout) as { ok: boolean; result: RunReport };
      expect(envelope.ok).toBe(true);
      expect(envelope.result.outcome).toBe('completed');
      expect(envelope.result.terminals).toEqual([]);
      expect(envelope.result.playbacks).toHaveLength(1);
      const videoPath = join(runDir, 'playback.mp4');
      expect(envelope.result.playbacks[0]).toEqual({
        projectId: 'desktop-demo',
        schemaVersion: 2,
        video: videoPath,
      });
      expect(existsSync(videoPath)).toBe(true);
      expect(statSync(videoPath).size).toBeGreaterThan(0);

      // The documented project-file mapping resolves the same run, reuses the
      // cached video and prints the video path in the human report.
      const human = await run(['orchestrate', doc, '--project', `desktop-demo=${projectFile}`]);
      expect(human.exitCode).toBe(EXIT_CODES.success);
      expect(human.stdout).toContain(`Playback desktop-demo (v2): ${videoPath}`);
      expect(existsSync(videoPath)).toBe(true);
      // The stored project, frames and timeline are not modified by playback.
      expect(readFileSync(projectFile, 'utf8')).toBe(projectBefore);
      expect(readFileSync(join(runDir, 'frames.json'), 'utf8')).toBe(framesBefore);
      expect(readFileSync(join(runDir, 'timeline.json'), 'utf8')).toBe(timelineBefore);
    },
    60_000,
  );

  it('marks a playback step failed when stored frames cannot be rendered', async () => {
    const dir = tempDir();
    const runDir = writeDesktopRun(dir, { removeFrame: true });
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([playbackStep('intro', 'desktop-demo', 2)], { targets: [] }),
    );

    const invocation = await runCi(['orchestrate', doc, '--project', `desktop-demo=${runDir}`]);

    expect(invocation.exitCode).toBe(EXIT_CODES.runtime);
    const envelope = JSON.parse(invocation.stdout) as {
      ok: boolean;
      exitCode: number;
      error: { kind: string; message: string };
      result: RunReport;
    };
    expect(envelope).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.runtime,
      error: { kind: 'runtime' },
    });
    expect(envelope.result.steps[0]).toMatchObject({
      id: 'intro',
      type: 'playback',
      status: 'failed',
      detail: 'The playback step failed.',
    });
    expect(envelope.result.playbacks).toEqual([]);
  });
});

describe('playback project resolution', () => {
  it('parses repeatable id=path mappings and rejects invalid entries', () => {
    const mappings = parseProjectMappings(['demo=/tmp/demo.journey.json', 'run=/tmp/run=1']);
    expect(mappings.get('demo')).toBe('/tmp/demo.journey.json');
    expect(mappings.get('run')).toBe('/tmp/run=1');
    for (const entry of ['', 'no-equals', '=path', 'id=']) {
      expect(() => parseProjectMappings([entry])).toThrow(CliUsageError);
      expect(() => parseProjectMappings([entry])).toThrow(
        /Project mapping must have the form id=path/,
      );
    }
    expect(() => parseProjectMappings(['bad id=/tmp/x'])).toThrow(/Invalid project id/);
    expect(() => parseProjectMappings(['demo=/tmp/a', 'demo=/tmp/b'])).toThrow(
      /Duplicate project mapping id "demo"/,
    );
  });

  it('rejects unmapped, mismatched and incomplete projects before the runner starts', async () => {
    const dir = tempDir();
    const docV2 = writeJson(
      dir,
      'v2.json',
      makeDoc([playbackStep('intro', 'saved-demo', 2)], { targets: [] }),
    );
    const missing = await runCi(['orchestrate', docV2]);
    expect(missing.exitCode).toBe(EXIT_CODES.validation);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.validation,
      error: {
        kind: 'validation',
        message:
          'Playback project "saved-demo" has no local mapping. Pass --project saved-demo=PATH with a local project file or run directory.',
      },
    });

    const browserFile = writeJson(
      dir,
      'browser.journey.json',
      browserProject('http://localhost:3000'),
    );
    const mismatch = await runCi(['orchestrate', docV2, '--project', `saved-demo=${browserFile}`]);
    expect(mismatch.exitCode).toBe(EXIT_CODES.validation);
    expect(mismatch.stdout).toContain('is schemaVersion 1, but the step expects schemaVersion 2');

    const docV1 = writeJson(
      dir,
      'v1.json',
      makeDoc([playbackStep('intro', 'browser-demo', 1)], { targets: [] }),
    );
    const runDir = writeDesktopRun(dir);
    const wrongWay = await runCi(['orchestrate', docV1, '--project', `browser-demo=${runDir}`]);
    expect(wrongWay.exitCode).toBe(EXIT_CODES.validation);
    expect(wrongWay.stdout).toContain('is schemaVersion 2, but the step expects schemaVersion 1');

    // A v2 project file outside its run directory has no stored frames beside it.
    const v2Project = JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'));
    const outside = writeJson(dir, 'outside.journey.json', v2Project);
    const outsideRun = await runCi(['orchestrate', docV2, '--project', `saved-demo=${outside}`]);
    expect(outsideRun.exitCode).toBe(EXIT_CODES.validation);
    expect(outsideRun.stdout).toContain(
      'needs its run directory with frames.json and timeline.json',
    );

    const missingFile = await runCi([
      'orchestrate',
      docV2,
      '--project',
      `saved-demo=${join(dir, 'missing.journey.json')}`,
    ]);
    expect(missingFile.exitCode).toBe(EXIT_CODES.validation);

    const emptyRunDir = join(dir, 'empty-run');
    mkdirSync(emptyRunDir, { recursive: true });
    const missingRunDir = await runCi([
      'orchestrate',
      docV2,
      '--project',
      `saved-demo=${emptyRunDir}`,
    ]);
    expect(missingRunDir.exitCode).toBe(EXIT_CODES.validation);
    expect(missingRunDir.stdout).toContain('without demo.journey.json');
  });

  it('rejects malformed project mappings as validation errors', async () => {
    const dir = tempDir();
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([playbackStep('intro', 'saved-demo', 2)], { targets: [] }),
    );
    const invocation = await runCi(['orchestrate', doc, '--project', 'not-a-mapping']);
    expect(invocation.exitCode).toBe(EXIT_CODES.validation);
    const envelope = JSON.parse(invocation.stdout) as {
      error: { kind: string; message: string };
    };
    expect(envelope.error).toEqual({
      kind: 'validation',
      message: 'Project mapping must have the form id=path.',
    });
  });
});
