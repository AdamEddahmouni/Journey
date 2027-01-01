import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CliUsageError, EXIT_CODES } from './ci.js';
import { createProgram, runCli } from './index.js';
import { parseTerminalProfile } from './orchestrate.js';

/**
 * `journey orchestrate` CLI contract tests: real PTY terminal steps through
 * the core runner, the PTY adapter and the redactor, with no browser and no
 * Studio surface.
 */

const CHILD_SCRIPT = `
const readline = require('node:readline');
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

const PROVIDER_SECRET = 'ghp_OrchTest1234567890';
const DECLARED_SECRET = 'orch-declared-secret-42';
const ALLOWED_COMMANDS = ['secret', 'envsecret', 'color'];

interface TerminalReport {
  targetId: string;
  output: string;
  redaction: {
    counts: Record<string, number>;
    redactedStepIds: string[];
    totalRedactions: number;
  };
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

/** Run a non-CI invocation in-process and capture its stdout (console and stream). */
async function run(args: string[]): Promise<{ exitCode: number; stdout: string }> {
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
  try {
    await createProgram().parseAsync(['node', 'journey', ...args]);
  } finally {
    log.mockRestore();
    write.mockRestore();
  }
  return { exitCode: process.exitCode ?? 0, stdout };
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
async function runCi(args: string[]): Promise<{ exitCode: number; stdout: string }> {
  process.exitCode = 0;
  let stdout = '';
  const write = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
  try {
    await runCli(['node', 'journey', '--ci', ...args]);
  } finally {
    write.mockRestore();
  }
  return { exitCode: process.exitCode ?? 0, stdout };
}

beforeAll(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), 'journey-orchestrate-fixture-'));
  childScript = join(fixtureDir, 'child.cjs');
  writeFileSync(childScript, CHILD_SCRIPT, 'utf8');
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(() => {
  rmSync(fixtureDir, { recursive: true, force: true });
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
  }, 20_000);

  it('escapes terminal control sequences in human output', async () => {
    const dir = tempDir();
    const profile = writeProfile(dir);
    const doc = writeJson(
      dir,
      'orchestration.json',
      makeDoc([commandStep('cmd-color', 'color'), waitStep('wait-color', 'COLOR-OUTPUT')]),
    );

    const result = await run(['orchestrate', doc, '--profile', profile]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Orchestration cli-orchestration: completed');
    expect(result.stdout).toContain('executed   cmd-color  terminal');
    expect(result.stdout).toContain('Terminal shell (redacted output):');
    expect(result.stdout).toContain('\\x1b[31mCOLOR-OUTPUT\\x1b[0m');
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

  it('refuses playback steps and invalid documents before running', async () => {
    const dir = tempDir();
    const playbackDoc = writeJson(
      dir,
      'playback.json',
      makeDoc(
        [{ type: 'playback', id: 'intro', project: { id: 'saved-demo', schemaVersion: 2 } }],
        {
          targets: [],
        },
      ),
    );
    await expect(run(['orchestrate', playbackDoc])).rejects.toThrow(
      /Playback steps are not supported by "journey orchestrate" yet \(step "intro"\)/,
    );
    const playbackCi = await runCi(['orchestrate', playbackDoc]);
    expect(playbackCi.exitCode).toBe(EXIT_CODES.validation);
    expect(JSON.parse(playbackCi.stdout)).toMatchObject({
      command: 'orchestrate',
      ok: false,
      exitCode: EXIT_CODES.validation,
      error: { kind: 'validation' },
    });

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
      env: { API_TOKEN: 123456789 },
    });
    const envError = await run(['orchestrate', doc, '--profile', invalidEnv]).catch(
      (cause: unknown) => cause,
    );
    expect(envError).toBeInstanceOf(CliUsageError);
    expect((envError as Error).message).toMatch(/invalid "env"/);
    expect((envError as Error).message).not.toContain('123456789');

    const first = writeJson(dir, 'first.json', { id: 'test-shell' });
    const second = writeJson(dir, 'second.json', { id: 'test-shell' });
    await expect(
      run(['orchestrate', doc, '--profile', first, '--profile', second]),
    ).rejects.toThrow(/Duplicate terminal profile id "test-shell"/);
  });
});

describe('parseTerminalProfile', () => {
  it('accepts the documented local profile fields', () => {
    expect(
      parseTerminalProfile(
        {
          id: 'dev-shell',
          program: '/bin/sh',
          args: ['-l'],
          cwd: '/work',
          env: { TERM: 'xterm' },
          secretEnv: ['API_TOKEN'],
          home: '/home/dev',
          temp: ['/tmp'],
          allowUnattendedCommands: true,
        },
        'profile.json',
      ),
    ).toEqual({
      id: 'dev-shell',
      program: '/bin/sh',
      args: ['-l'],
      cwd: '/work',
      env: { TERM: 'xterm' },
      secretEnv: ['API_TOKEN'],
      home: '/home/dev',
      temp: ['/tmp'],
      allowUnattendedCommands: true,
    });
  });

  it('rejects missing ids, unknown fields and wrong types', () => {
    expect(() => parseTerminalProfile([], 'p')).toThrow(/must be a JSON object/);
    expect(() => parseTerminalProfile({}, 'p')).toThrow(/needs a non-empty string "id"/);
    expect(() => parseTerminalProfile({ id: '  ' }, 'p')).toThrow(/needs a non-empty string "id"/);
    expect(() => parseTerminalProfile({ id: 'x', extra: true }, 'p')).toThrow(
      /unknown field "extra"/,
    );
    expect(() => parseTerminalProfile({ id: 'x', program: 1 }, 'p')).toThrow(/invalid "program"/);
    expect(() => parseTerminalProfile({ id: 'x', args: 'nope' }, 'p')).toThrow(/invalid "args"/);
    expect(() => parseTerminalProfile({ id: 'x', cwd: 1 }, 'p')).toThrow(/invalid "cwd"/);
    expect(() => parseTerminalProfile({ id: 'x', env: [] }, 'p')).toThrow(/invalid "env"/);
    expect(() => parseTerminalProfile({ id: 'x', secretEnv: [1] }, 'p')).toThrow(
      /invalid "secretEnv"/,
    );
    expect(() => parseTerminalProfile({ id: 'x', home: 1 }, 'p')).toThrow(/invalid "home"/);
    expect(() => parseTerminalProfile({ id: 'x', temp: [1] }, 'p')).toThrow(/invalid "temp"/);
    expect(() => parseTerminalProfile({ id: 'x', allowUnattendedCommands: 'yes' }, 'p')).toThrow(
      /invalid "allowUnattendedCommands"/,
    );
  });
});
