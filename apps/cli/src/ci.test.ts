import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { AmbiguousTargetError, PlanValidationError, SafetyError } from '@journey/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  askConfirmation,
  classifyError,
  CliUsageError,
  createRuntime,
  errorMessage,
  EXIT_CODES,
} from './ci.js';
import { runCli } from './index.js';

/**
 * The CI contract: one JSON document on stdout, no stdin reads, classified
 * exit codes. These tests drive the real CLI in-process.
 */

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-ci-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const url = 'http://localhost:3000';
const navigate = { id: 'step-001', action: 'navigate', url };
const safeSteps = [
  navigate,
  { id: 'step-002', action: 'hover', target: { strategy: 'role', role: 'button', name: 'Start' } },
];
const unsafeSteps = [
  navigate,
  {
    id: 'step-002',
    action: 'click',
    target: { strategy: 'role', role: 'button', name: 'Send message' },
  },
];

const presentation = { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' };

function writeProject(dir: string, name: string, steps: unknown[]): string {
  const file = join(dir, name);
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      name: 'CI project',
      target: { url },
      presentation,
      steps,
    }),
  );
  return file;
}

interface Invocation {
  exitCode: number;
  stdout: string;
}

/** Run one `journey --ci ...` invocation and capture exactly what stdout got. */
async function runCi(args: string[]): Promise<Invocation> {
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

/**
 * A stdin that looks like a terminal and records every listener readline would
 * attach. It never ends, so any command that actually waits on it hangs the
 * test instead of silently passing.
 */
function stubStdin(): { listeners: string[]; restore: () => void } {
  const stream = new PassThrough();
  Object.defineProperty(stream, 'isTTY', { value: true });
  const listeners: string[] = [];
  const on = stream.on.bind(stream);
  stream.on = ((event: string, listener: (...args: never[]) => void) => {
    listeners.push(event);
    return on(event, listener as (...args: unknown[]) => void);
  }) as typeof stream.on;
  const spy = vi
    .spyOn(process, 'stdin', 'get')
    .mockReturnValue(stream as unknown as typeof process.stdin);
  return { listeners, restore: () => spy.mockRestore() };
}

function parsed(invocation: Invocation): Record<string, unknown> {
  return JSON.parse(invocation.stdout) as Record<string, unknown>;
}

describe('CI exit codes', () => {
  it('classifies every failure kind', () => {
    expect(classifyError(new SafetyError('blocked'))).toEqual({
      kind: 'safety',
      exitCode: EXIT_CODES.safety,
    });
    expect(
      classifyError(
        new PlanValidationError([{ code: 'unknown-role', severity: 'error', message: 'bad role' }]),
      ),
    ).toEqual({ kind: 'validation', exitCode: EXIT_CODES.validation });
    expect(
      classifyError(
        new PlanValidationError([
          { code: 'consequential-action', severity: 'error', message: 'blocked' },
        ]),
      ),
    ).toEqual({ kind: 'safety', exitCode: EXIT_CODES.safety });
    expect(classifyError(new CliUsageError('bad option'))).toEqual({
      kind: 'validation',
      exitCode: EXIT_CODES.validation,
    });
    expect(classifyError({ issues: [] })).toEqual({
      kind: 'validation',
      exitCode: EXIT_CODES.validation,
    });
    expect(classifyError(new Error('browser crashed'))).toEqual({
      kind: 'runtime',
      exitCode: EXIT_CODES.runtime,
    });
    expect(
      classifyError(new AmbiguousTargetError('Run stopped: ambiguous target', ['Save'])),
    ).toEqual({ kind: 'runtime', exitCode: EXIT_CODES.runtime });
  });

  it('returns 0 and a result document on success', async () => {
    const dir = tempDir();
    const invocation = await runCi(['validate', writeProject(dir, 'safe.json', safeSteps)]);
    expect(invocation.exitCode).toBe(EXIT_CODES.success);
    expect(parsed(invocation)).toMatchObject({
      schemaVersion: 1,
      command: 'validate',
      ok: true,
      exitCode: 0,
    });
  });

  it('returns the validation code for an unusable input', async () => {
    const invocation = await runCi(['validate', join(tempDir(), 'missing.json')]);
    expect(invocation.exitCode).toBe(EXIT_CODES.validation);
    expect(parsed(invocation)).toMatchObject({
      command: 'validate',
      ok: false,
      exitCode: 2,
      error: { kind: 'validation' },
    });
  });

  it('returns the safety code when only the safety policy blocks the project', async () => {
    const dir = tempDir();
    const invocation = await runCi(['validate', writeProject(dir, 'unsafe.json', unsafeSteps)]);
    expect(invocation.exitCode).toBe(EXIT_CODES.safety);
    expect(parsed(invocation)).toMatchObject({
      command: 'validate',
      ok: false,
      exitCode: 3,
      error: { kind: 'safety' },
    });
  });

  it('redacts secrets from CI error messages', () => {
    const message = errorMessage(
      new Error(
        'page.goto failed at https://alice:CANARY_CI_PASSWORD@example.test/callback?access_token=CANARY_CI_TOKEN with Bearer CANARY_CI_BEARER',
      ),
    );
    expect(message).toContain('https://example.test/callback?access_token=redacted');
    expect(message).toContain('Bearer [redacted]');
    expect(message).not.toContain('CANARY_CI');
  });

  it('classifies parser usage errors as validation', async () => {
    const missing = await runCi(['validate']);
    expect(missing.exitCode).toBe(EXIT_CODES.validation);
    expect(parsed(missing)).toMatchObject({ command: 'validate', ok: false });

    const unknown = await runCi(['bogus']);
    expect(unknown.exitCode).toBe(EXIT_CODES.validation);
    expect(parsed(unknown)).toMatchObject({ command: 'bogus', ok: false });
  });
});

describe('CI mode never reads stdin', () => {
  it('runs or refuses every command without attaching a stdin listener', async () => {
    const dir = tempDir();
    const projectFile = writeProject(dir, 'project.json', safeSteps);
    const stepsFile = join(dir, 'steps.json');
    writeFileSync(stepsFile, JSON.stringify(safeSteps));
    const script = join(dir, 'actions.json');
    writeFileSync(
      script,
      JSON.stringify([{ kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' }]),
    );

    const stdin = stubStdin();
    try {
      const cases: Array<{ args: string[]; exitCode: number }> = [
        { args: ['init', '-o', join(dir, 'draft.json')], exitCode: 0 },
        { args: ['validate', projectFile], exitCode: 0 },
        {
          args: [
            'plan',
            url,
            '--planner',
            'manual',
            '--steps',
            stepsFile,
            '--out',
            join(dir, 'plan.json'),
          ],
          exitCode: 0,
        },
        { args: ['session', 'save', url], exitCode: EXIT_CODES.validation },
        { args: ['mcp'], exitCode: EXIT_CODES.validation },
        { args: ['studio'], exitCode: EXIT_CODES.validation },
        { args: ['demo', '--serve'], exitCode: EXIT_CODES.validation },
        { args: ['orchestrate', join(dir, 'missing.json')], exitCode: EXIT_CODES.validation },
        {
          args: [
            'agent',
            'open notepad',
            '--fake',
            '--script',
            script,
            '--out',
            join(dir, 's.json'),
          ],
          exitCode: 0,
        },
      ];
      for (const { args, exitCode } of cases) {
        const invocation = await runCi(args);
        expect(invocation.exitCode, args.join(' ')).toBe(exitCode);
      }
      expect(stdin.listeners).toEqual([]);
    } finally {
      stdin.restore();
    }
  });

  it('presents in a real browser without prompting', async () => {
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<html><body><h1>Hello</h1><button>Start</button></body></html>');
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const target = `http://127.0.0.1:${port}`;
    const dir = tempDir();
    const file = join(dir, 'project.json');
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Present',
        target: { url: target },
        presentation,
        steps: [
          { id: 'step-001', action: 'navigate', url: target },
          { id: 'step-002', action: 'wait', durationMs: 10 },
        ],
      }),
    );
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });

    const stdin = stubStdin();
    try {
      const invocation = await runCi(['present', file, '--headless']);
      expect(invocation.exitCode).toBe(0);
      expect(parsed(invocation)).toMatchObject({ command: 'present', ok: true });
      expect(stdin.listeners).toEqual([]);
      // The step narrative is human output: stderr in CI mode.
      expect(errors.join('\n')).toMatch(/\[1\/2\]/);
    } finally {
      stdin.restore();
      server.close();
    }
  }, 60_000);

  it('stops a presentation on an ambiguous target with exit code 1 and never clicks', async () => {
    let clicks = 0;
    const clickable =
      "fetch('/clicked', { method: 'POST' }).then(() => { document.title = 'clicked'; })";
    const server = createServer((request, response) => {
      if (request.method === 'POST' && request.url === '/clicked') {
        clicks += 1;
        response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
        return;
      }
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(
        `<html><body><button onclick="${clickable}">Save</button><button onclick="${clickable}">Save</button></body></html>`,
      );
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const target = `http://127.0.0.1:${port}`;
    const dir = tempDir();
    const file = join(dir, 'ambiguous.json');
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Ambiguous presentation',
        target: { url: target },
        presentation,
        steps: [
          { id: 'step-001', action: 'navigate', url: target },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Save' },
          },
        ],
      }),
    );
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    try {
      const invocation = await runCi(['present', file, '--headless']);
      expect(invocation.exitCode).toBe(EXIT_CODES.runtime);
      const document = parsed(invocation);
      expect(document).toMatchObject({
        command: 'present',
        ok: false,
        exitCode: EXIT_CODES.runtime,
        error: { kind: 'runtime', code: 'AMBIGUOUS_TARGET' },
      });
      expect((document.error as { message: string }).message).toMatch(
        /^Run stopped: ambiguous target button "Save" resolved to 2 elements/,
      );
      expect((document.error as { message: string }).message).not.toContain('Paused');
      expect(errors.join('\n')).toMatch(/Step 2 failed: Run stopped: ambiguous target/);
      expect(clicks).toBe(0);
    } finally {
      server.close();
    }
  }, 60_000);

  it('blocks a side effect under --no-side-effects with exit code 3, and allows an explicit allowlist', async () => {
    let writes = 0;
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      if (request.method === 'POST' && path === '/api/save') {
        writes += 1;
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
        return;
      }
      response.setHeader('content-type', 'text/html');
      response.end(
        '<html><body><button id="save">Save</button><script>document.getElementById("save").addEventListener("click", () => fetch("/api/save?token=secret", { method: "POST" }))</script></body></html>',
      );
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const target = `http://127.0.0.1:${port}`;
    const dir = tempDir();
    const file = join(dir, 'project.json');
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Side-effect CI',
        target: { url: target },
        presentation,
        steps: [
          { id: 'step-001', action: 'navigate', url: target },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Save' },
          },
          { id: 'step-003', action: 'wait', durationMs: 200 },
        ],
      }),
    );
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    try {
      const blocked = await runCi(['preview', file, '--headless', '--no-side-effects']);
      expect(blocked.exitCode).toBe(EXIT_CODES.safety);
      expect(writes).toBe(0);
      expect(parsed(blocked)).toMatchObject({
        command: 'preview',
        ok: false,
        exitCode: 3,
        error: { kind: 'safety' },
      });
      const blockedDoc = parsed(blocked) as { error: { message: string } };
      expect(blockedDoc.error.message).toContain(`POST ${target}/api/save`);
      expect(blockedDoc.error.message).not.toContain('secret');

      const invalid = await runCi(['preview', file, '--headless', '--allow-request', 'nonsense']);
      expect(invalid.exitCode).toBe(EXIT_CODES.validation);
      expect(parsed(invalid)).toMatchObject({
        command: 'preview',
        ok: false,
        exitCode: 2,
        error: { kind: 'validation' },
      });

      const allowed = await runCi([
        'preview',
        file,
        '--headless',
        '--no-side-effects',
        '--allow-request',
        `POST ${target}/api/save`,
      ]);
      expect(allowed.exitCode).toBe(EXIT_CODES.success);
      expect(writes).toBe(1);
      expect(parsed(allowed)).toMatchObject({
        command: 'preview',
        ok: true,
        result: {
          guard: {
            policy: 'no-side-effects',
            outcome: 'passed',
            allowlistedRequests: [{ method: 'POST', origin: target, path: '/api/save' }],
          },
        },
      });
    } finally {
      server.close();
    }
  }, 120_000);

  it('does not even inspect stdin to decide whether it is interactive', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
    Object.defineProperty(process, 'stdin', {
      configurable: true,
      get() {
        throw new Error('stdin was inspected');
      },
    });
    try {
      expect(createRuntime(() => true).interactive).toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(process, 'stdin', descriptor);
    }
  });

  it('answers a confirmation with "no" instead of prompting', async () => {
    await expect(
      askConfirmation(
        createRuntime(() => true),
        'Record?',
      ),
    ).resolves.toBe(false);
  });
});

describe('CI output contract', () => {
  it('keeps stdout machine-readable by moving human logs to stderr', async () => {
    const dir = tempDir();
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });

    const invocation = await runCi(['init', '-o', join(dir, 'demo.json')]);

    expect(() => JSON.parse(invocation.stdout)).not.toThrow();
    expect(errors.join('\n')).toMatch(/Created/);
  });

  it('reports artifact paths for upload', async () => {
    const dir = tempDir();
    const out = join(dir, 'demo.json');
    const initialized = await runCi(['init', '-o', out]);
    expect((parsed(initialized) as { result: { out: string } }).result.out).toBe(resolve(out));

    const stepsFile = join(dir, 'steps.json');
    writeFileSync(stepsFile, JSON.stringify(safeSteps));
    const planOut = join(dir, 'plan.json');
    const planned = await runCi([
      'plan',
      url,
      '--planner',
      'manual',
      '--steps',
      stepsFile,
      '--out',
      planOut,
    ]);
    expect((parsed(planned) as { result: { out: string } }).result.out).toBe(resolve(planOut));
  });

  it('keeps the document shape stable', async () => {
    const dir = tempDir();
    const success = await runCi(['validate', writeProject(dir, 'safe.json', safeSteps)]);
    expect(JSON.parse(success.stdout.split(dir).join('<dir>'))).toMatchSnapshot();

    const refusal = await runCi(['validate', writeProject(dir, 'unsafe.json', unsafeSteps)]);
    expect(JSON.parse(refusal.stdout.split(dir).join('<dir>'))).toMatchSnapshot();
  });
});
