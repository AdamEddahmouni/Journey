import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatConfirmation } from './commands.js';
import { createProgram } from './index.js';

/**
 * CLI contract tests that need no browser: manual planning is file-based, and
 * validate reports the shared semantic issues.
 */

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

const url = 'http://localhost:3000';
const navigate = { id: 'step-001', action: 'navigate', url };
const validSteps = [
  navigate,
  { id: 'step-002', action: 'hover', target: { strategy: 'role', role: 'button', name: 'Start' } },
];

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('journey CLI', () => {
  it('explains how to use manual planning instead of crashing', async () => {
    await expect(run(['plan', url, '--planner', 'manual'])).rejects.toThrow(
      /Manual planning needs an action sequence/,
    );
  });

  it('plans manually from a steps file and writes a project', async () => {
    const dir = tempDir();
    const stepsFile = join(dir, 'steps.json');
    const outFile = join(dir, 'demo.journey.json');
    writeFileSync(stepsFile, JSON.stringify(validSteps));

    await run(['plan', url, '--planner', 'manual', '--steps', stepsFile, '--out', outFile]);

    const project = JSON.parse(readFileSync(outFile, 'utf8')) as { steps: unknown[] };
    expect(project.steps).toHaveLength(2);
  });

  it('prints machine-readable plan output with --json', async () => {
    const dir = tempDir();
    const stepsFile = join(dir, 'steps.json');
    const outFile = join(dir, 'demo.journey.json');
    writeFileSync(stepsFile, JSON.stringify(validSteps));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run([
        'plan',
        url,
        '--planner',
        'manual',
        '--steps',
        stepsFile,
        '--out',
        outFile,
        '--json',
      ]);
      const printed = log.mock.calls.flat().join('\n');
      const parsed = JSON.parse(printed) as {
        planner: string;
        steps: unknown[];
        notes: string[];
        narrative: unknown;
      };
      expect(parsed.planner).toBe('manual');
      expect(parsed.steps).toHaveLength(2);
      expect(parsed.narrative).toBeNull();
      // The file note is separate from the JSON document.
      expect(error.mock.calls.flat().join('\n')).toContain('Wrote');
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('rejects a malformed manual step with its position', async () => {
    const dir = tempDir();
    const stepsFile = join(dir, 'steps.json');
    writeFileSync(
      stepsFile,
      JSON.stringify([
        navigate,
        { id: 'step-002', action: 'click', target: { strategy: 'role', role: 'buttn', name: 'X' } },
      ]),
    );
    await expect(
      run([
        'plan',
        url,
        '--planner',
        'manual',
        '--steps',
        stepsFile,
        '--out',
        join(dir, 'out.json'),
      ]),
    ).rejects.toThrow(/Step 2 .*Unknown ARIA role "buttn"/);
  });

  it('rejects a manual plan that cannot start', async () => {
    const dir = tempDir();
    const stepsFile = join(dir, 'steps.json');
    writeFileSync(
      stepsFile,
      JSON.stringify([
        {
          id: 'step-001',
          action: 'hover',
          target: { strategy: 'role', role: 'button', name: 'X' },
        },
      ]),
    );
    await expect(
      run([
        'plan',
        url,
        '--planner',
        'manual',
        '--steps',
        stepsFile,
        '--out',
        join(dir, 'out.json'),
      ]),
    ).rejects.toThrow(/must navigate to the application before/);
  });

  it('validate reports a valid project', async () => {
    const dir = tempDir();
    const file = join(dir, 'project.json');
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        name: 'CLI project',
        target: { url },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: validSteps,
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run(['validate', file]);
      expect(log.mock.calls.flat().join('\n')).toMatch(/Valid project/);
      expect(process.exitCode).toBe(0);
    } finally {
      log.mockRestore();
    }
  });

  it('validate reports a safety refusal with the safety exit code', async () => {
    const dir = tempDir();
    const file = join(dir, 'project.json');
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Bad project',
        target: { url },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          navigate,
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Send message' },
          },
        ],
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(['validate', file]);
      expect(log.mock.calls.flat().join('\n')).toMatch(/Refusing consequential action/);
      expect(error.mock.calls.flat().join('\n')).toMatch(/Invalid project/);
      expect(process.exitCode).toBe(3);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('doctor reports the AI endpoint without printing the API key', async () => {
    vi.stubEnv('JOURNEY_AI_BASE_URL', 'https://api.example.com/v1');
    vi.stubEnv('JOURNEY_AI_API_KEY', 'super-secret-key');
    vi.stubEnv('JOURNEY_AI_MODEL', 'model');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(['doctor']);
      const output = [...log.mock.calls, ...error.mock.calls].flat().join('\n');
      expect(output).toContain('https://api.example.com');
      expect(output).not.toContain('super-secret-key');
    } finally {
      log.mockRestore();
      error.mockRestore();
      vi.unstubAllEnvs();
    }
    // Doctor shells out to ffmpeg/ffprobe; under a loaded parallel run the
    // default 30 s budget is tight even though it takes ~5 s alone.
  }, 60_000);

  it('doctor --engines reports the Blood endpoint as unreachable without a server', async () => {
    vi.stubEnv('JOURNEY_BLOOD_CDP_URL', 'http://127.0.0.1:1');
    // The --ci document is written with process.stdout.write, not console.log.
    const written: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(['--ci', 'doctor', '--engines']);
      expect(process.exitCode).toBe(1);
      const document = JSON.parse(written.join('')) as {
        command: string;
        ok: boolean;
        result: { engines: Array<{ engine: string; reachable: boolean }> };
      };
      expect(document.command).toBe('doctor');
      expect(document.ok).toBe(false);
      expect(document.result.engines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ engine: 'chromium' }),
          expect.objectContaining({ engine: 'blood', reachable: false }),
        ]),
      );
    } finally {
      stdout.mockRestore();
      error.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('doctor --engines reports a non-loopback Blood URL as refused', async () => {
    vi.stubEnv('JOURNEY_BLOOD_CDP_URL', 'http://192.0.2.10:9222');
    const written: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(['--ci', 'doctor', '--engines']);
      expect(process.exitCode).toBe(1);
      const document = JSON.parse(written.join('')) as {
        ok: boolean;
        result: {
          engines: Array<{ engine: string; reachable: boolean; error?: string }>;
        };
      };
      const blood = document.result.engines.find((entry) => entry.engine === 'blood');
      expect(document.ok).toBe(false);
      expect(blood?.reachable).toBe(false);
      expect(blood?.error).toMatch(/loopback/i);
    } finally {
      stdout.mockRestore();
      error.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('rejects a non-loopback --blood-cdp-url before discovery starts', async () => {
    const dir = tempDir();
    await expect(
      run([
        'discover',
        url,
        '--engine',
        'blood',
        '--blood-cdp-url',
        'http://10.0.0.5:9222',
        '--discovery-cache',
        join(dir, 'cache'),
      ]),
    ).rejects.toThrow(/loopback/i);
  });

  it('rejects an unknown --engine before any browser starts', async () => {
    await expect(run(['discover', url, '--engine', 'webkit'])).rejects.toThrow(
      /Unknown browser engine "webkit"/,
    );
  });

  it('requires --discovery-cache with --clear-discovery-cache', async () => {
    await expect(run(['discover', url, '--clear-discovery-cache'])).rejects.toThrow(
      /requires --discovery-cache/,
    );
  });

  it('clears the discovery cache directory before discovery starts', async () => {
    const dir = tempDir();
    const cacheDir = join(dir, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, 'stale.json'), '{}');
    await expect(
      run([
        'discover',
        url,
        '--engine',
        'blood',
        '--blood-cdp-url',
        'http://10.0.0.5:9222',
        '--clear-discovery-cache',
        '--discovery-cache',
        cacheDir,
      ]),
    ).rejects.toThrow(/loopback/);
    expect(existsSync(cacheDir)).toBe(false);
  });

  it('rejects an unknown export format with the supported list', async () => {
    await expect(run(['export', 'missing-run', '--format', 'avi'])).rejects.toThrow(
      /Use mp4, webm or gif/,
    );
  });

  it('rejects an invalid composition worker count before touching the run', async () => {
    await expect(run(['export', 'missing-run', '--workers', '0'])).rejects.toThrow(
      /--workers must be auto or an integer between 1 and 8/,
    );
  });

  it('rejects an unknown encoder before touching the run', async () => {
    await expect(run(['export', 'missing-run', '--encoder', 'bogus'])).rejects.toThrow(
      /--encoder must be software, qsv, nvenc or auto/,
    );
  });

  it('runs an agent session against the fake desktop from a script', async () => {
    const dir = tempDir();
    const script = join(dir, 'actions.json');
    const out = join(dir, 'session.json');
    writeFileSync(
      script,
      JSON.stringify([{ kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' }]),
    );

    await run(['agent', 'open notepad', '--fake', '--script', script, '--out', out, '--json']);

    const session = JSON.parse(readFileSync(out, 'utf8')) as {
      kind: string;
      entries: Array<{ result: string }>;
    };
    expect(session.kind).toBe('agent.session');
    expect(session.entries).toHaveLength(1);
    expect(session.entries[0].result).toBe('executed');
  });

  it('explains that the agent needs a model when none is configured', async () => {
    vi.stubEnv('JOURNEY_AI_BASE_URL', '');
    vi.stubEnv('JOURNEY_AI_MODEL', '');
    await expect(run(['agent', 'do something', '--fake'])).rejects.toThrow(/needs a model/);
  });

  it('agent confirmation names the action and bounds its JSON', () => {
    expect(
      formatConfirmation({ kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' }, [
        'window focus',
      ]),
    ).toBe(
      'Allow window (window focus): {"kind":"window","id":"a1","operation":"focus","app":"notepad.exe"}',
    );

    const action = { kind: 'keys', id: 'a2', input: { type: 'text', text: 'x'.repeat(300) } };
    const json = JSON.stringify(action);
    expect(json.length).toBeGreaterThan(200);
    expect(formatConfirmation(action, ['typed text is editable'])).toBe(
      `Allow keys (typed text is editable): ${json.slice(0, 200)}...`,
    );
  });

  it('agent accepts --no-frames', async () => {
    const dir = tempDir();
    const script = join(dir, 'actions.json');
    writeFileSync(
      script,
      JSON.stringify([{ kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' }]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run(['agent', 'open notepad', '--fake', '--script', script, '--no-frames']);
      expect(log.mock.calls.flat().join('\n')).toMatch(/completed \(1 action\(s\)\)/);
    } finally {
      log.mockRestore();
    }
  });

  it.skipIf(!hasFfmpeg)(
    'renders an experimental composition document through the CLI',
    async () => {
      const dir = tempDir();
      const compositionFile = join(dir, 'composition.json');
      const outFile = join(dir, 'composition.mp4');
      writeFileSync(
        compositionFile,
        JSON.stringify({
          schemaVersion: 2,
          name: 'CLI composition',
          stage: { width: 320, height: 240, fps: 10 },
          theme: 'dark',
          clips: [{ id: 'intro', kind: 'card', card: { title: 'Hello', durationMs: 200 } }],
        }),
      );
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await run(['compose', compositionFile, '-o', outFile]);
        expect(existsSync(outFile)).toBe(true);
        expect(log.mock.calls.flat().join(' ')).toMatch(/Composed \d+ frames/);
      } finally {
        log.mockRestore();
      }
    },
    60_000,
  );
  it('gives the agent session the model as its vision provider', async () => {
    const requests: Array<{ messages?: unknown }> = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const payload = JSON.parse(body) as { messages?: unknown };
        requests.push(payload);
        const text = JSON.stringify(payload.messages);
        let content: string;
        if (text.includes('You are locating one control')) {
          content = '{"point":{"x":0,"y":0}}';
        } else if (requests.length === 1) {
          content = JSON.stringify({
            action: {
              kind: 'pointer',
              id: 'x',
              gesture: {
                type: 'click',
                element: { app: 'notepad.exe', role: 'Button', name: 'Save' },
              },
            },
          });
        } else {
          content = '{"done":true,"summary":"done"}';
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    vi.stubEnv('JOURNEY_AI_BASE_URL', `http://127.0.0.1:${port}/v1`);
    vi.stubEnv('JOURNEY_AI_API_KEY', 'test-key');
    vi.stubEnv('JOURNEY_AI_MODEL', 'test-model');
    const dir = tempDir();
    const out = join(dir, 'session.json');
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(' '));
    });
    try {
      await run(['agent', 'click Save', '--fake', '--out', out, '--json']);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const disclosure = printed.join('\n');
    expect(disclosure).toContain('Desktop agent: sending');
    expect(disclosure).toContain('a screenshot of the desktop');
    expect(disclosure).not.toContain('no typed values, cookies or screenshots');
    const session = JSON.parse(readFileSync(out, 'utf8')) as {
      entries: Array<{ decision?: string; result: string; grounding?: { strategy: string } }>;
    };
    expect(
      requests.some((request) =>
        JSON.stringify(request.messages).includes('You are locating one control'),
      ),
    ).toBe(true);
    expect(session.entries).toHaveLength(1);
    expect(session.entries[0]).toMatchObject({
      decision: 'deny',
      result: 'refused',
      grounding: { strategy: 'vision-unverified' },
    });
  });
  it('agent --no-frames keeps every screenshot from leaving the machine', async () => {
    const requests: Array<{ messages?: unknown }> = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const payload = JSON.parse(body) as { messages?: unknown };
        requests.push(payload);
        const content =
          requests.length === 1
            ? JSON.stringify({
                action: {
                  kind: 'pointer',
                  id: 'x',
                  gesture: {
                    type: 'click',
                    element: { app: 'notepad.exe', role: 'Button', name: 'Save' },
                  },
                },
              })
            : '{"done":true,"summary":"done"}';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    vi.stubEnv('JOURNEY_AI_BASE_URL', `http://127.0.0.1:${port}/v1`);
    vi.stubEnv('JOURNEY_AI_API_KEY', 'test-key');
    vi.stubEnv('JOURNEY_AI_MODEL', 'test-model');
    const dir = tempDir();
    const out = join(dir, 'session.json');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run(['agent', 'click Save', '--fake', '--no-frames', '--out', out, '--json']);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests.some((request) => JSON.stringify(request.messages).includes('image_url'))).toBe(
      false,
    );
    expect(
      requests.some((request) =>
        JSON.stringify(request.messages).includes('You are locating one control'),
      ),
    ).toBe(false);
    const session = JSON.parse(readFileSync(out, 'utf8')) as {
      entries: Array<{ result: string; grounding?: unknown }>;
    };
    expect(session.entries).toHaveLength(1);
    expect(session.entries[0]).toMatchObject({ result: 'refused' });
    expect(session.entries[0]?.grounding).toBeUndefined();
  });

  it('agent --record opts in to frames and a timeline sidecar', async () => {
    const dir = tempDir();
    const script = join(dir, 'actions.json');
    const out = join(dir, 'session.json');
    const runs = join(dir, 'runs');
    writeFileSync(
      script,
      JSON.stringify([{ kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' }]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run([
        'agent',
        'open notepad',
        '--fake',
        '--script',
        script,
        '--record',
        runs,
        '--out',
        out,
        '--json',
      ]);
    } finally {
      log.mockRestore();
    }
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      kind: 'agent.session',
      entries: [{ result: 'executed' }],
    });
    const [runName] = readdirSync(runs);
    expect(runName).toBeDefined();
    const runDir = join(runs, runName!);
    expect(existsSync(join(runDir, 'recording.json'))).toBe(true);
    expect(existsSync(join(runDir, 'timeline.json'))).toBe(true);
    const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
    }>;
    expect(frames.length).toBeGreaterThan(0);
    expect(existsSync(join(runDir, 'frames', frames[0]!.file))).toBe(true);
  });

  it('session project writes a v2 desktop project and run directory', async () => {
    const dir = tempDir();
    const script = join(dir, 'actions.json');
    const out = join(dir, 'session.json');
    const recordings = join(dir, 'recordings');
    const projectOut = join(dir, 'project.journey.json');
    const runDirParent = join(dir, 'projected-runs');
    writeFileSync(
      script,
      JSON.stringify([{ kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' }]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run([
        'agent',
        'open notepad',
        '--fake',
        '--script',
        script,
        '--record',
        recordings,
        '--out',
        out,
        '--json',
      ]);
      const recordingDir = join(recordings, readdirSync(recordings)[0]!);
      await run([
        'session',
        'project',
        out,
        '--recording',
        recordingDir,
        '-o',
        projectOut,
        '--run-dir',
        runDirParent,
        '--name',
        'Recorded launch',
      ]);
    } finally {
      log.mockRestore();
    }
    const project = JSON.parse(readFileSync(projectOut, 'utf8')) as {
      schemaVersion: number;
      kind: string;
      name: string;
      steps: Array<{ action: string }>;
      source?: { redaction?: { executedEntries: number } };
    };
    expect(project).toMatchObject({
      schemaVersion: 2,
      kind: 'desktop',
      name: 'Recorded launch',
      steps: [{ action: 'desktop' }],
      source: { redaction: { executedEntries: 1 } },
    });
    const [projectedRun] = readdirSync(runDirParent);
    expect(projectedRun).toBeDefined();
    const runDir = join(runDirParent, projectedRun!);
    expect(existsSync(join(runDir, 'demo.journey.json'))).toBe(true);
    expect(existsSync(join(runDir, 'frames.json'))).toBe(true);
    expect(existsSync(join(runDir, 'timeline.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))).toMatchObject({
      source: 'desktop',
      status: 'captured',
    });
  });

  it('rejects unknown objective profiles and presentation variants before browser or run work', async () => {
    await expect(run(['plan', url, '--objective-profile', 'not-a-profile'])).rejects.toThrow(
      /objective profile/i,
    );
    await expect(
      run(['export', join(tempDir(), 'missing-run'), '--presentation-variant', 'not-a-variant']),
    ).rejects.toThrow(/presentation variant|Unknown variant/i);
  });
});
