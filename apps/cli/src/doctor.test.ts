import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from './ci.js';
import { runDoctor } from './commands.js';
import {
  applyDoctorFixes,
  collectDoctorChecks,
  defaultDoctorDeps,
  planDoctorFixes,
  printDoctorReport,
  summarizeCapabilities,
  type DoctorDeps,
} from './doctor.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-doctor-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

function fakeDeps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    nodeVersion: '24.22.1',
    hasCommand: (name) => name === 'ffmpeg' || name === 'ffprobe',
    checkChromium: () => ({ ok: true, detail: '/cache/chromium-1260/chrome', hint: 'install' }),
    aiProvider: () => undefined,
    installChromium: () => ({ ok: true, message: 'Installed Playwright Chromium.' }),
    chromiumInstallAvailable: () => ({ display: 'node playwright/cli.js install chromium' }),
    ...overrides,
  };
}

function captureRuntime(): { runtime: ReturnType<typeof createRuntime>; output: string[] } {
  const output: string[] = [];
  const runtime = createRuntime(() => false);
  const original = runtime.info;
  vi.spyOn(runtime, 'info').mockImplementation((message: string) => {
    output.push(message);
    original(message);
  });
  return { runtime, output };
}

describe('capability-grouped doctor checks', () => {
  it('keeps an unset optional AI provider as SKIP without hiding a ready recorder', () => {
    const checks = collectDoctorChecks(fakeDeps());
    expect(checks.map((check) => [check.id, check.capability, check.status])).toEqual([
      ['node', 'runtime', 'pass'],
      ['chromium', 'recording', 'pass'],
      ['ffmpeg', 'export', 'pass'],
      ['ffprobe', 'export', 'pass'],
      ['ai-config', 'optional-ai', 'skipped'],
    ]);
    expect(summarizeCapabilities(checks)).toEqual({
      runtime: 'ready',
      recording: 'ready',
      export: 'ready',
      'optional-ai': 'not-configured',
    });
    expect(checks.filter((check) => !check.ok)).toHaveLength(0);
  });

  it('reports a missing Chromium as a recording failure with a repair hint', () => {
    const checks = collectDoctorChecks(
      fakeDeps({
        checkChromium: () => ({
          ok: false,
          detail: '/cache/chromium-1260/chrome',
          hint: 'Install it with: journey doctor --fix --apply',
        }),
      }),
    );
    const chromium = checks.find((check) => check.id === 'chromium');
    expect(chromium).toMatchObject({ ok: false, capability: 'recording', status: 'fail' });
    expect(chromium?.hint).toMatch(/doctor --fix --apply/);
    expect(summarizeCapabilities(checks)).toMatchObject({
      runtime: 'ready',
      recording: 'needs-attention',
      export: 'ready',
      'optional-ai': 'not-configured',
    });
  });

  it('explains a mismatched Chromium build', () => {
    const checks = collectDoctorChecks(
      fakeDeps({
        checkChromium: () => ({
          ok: false,
          detail: '/cache/chromium-1270/chrome',
          hint: 'reinstall',
          expected: 'chromium-1270',
          otherInstalled: ['chromium-1260'],
        }),
      }),
    );
    expect(checks.find((check) => check.id === 'chromium')?.hint).toMatch(
      /Playwright expects chromium-1270, but found chromium-1260/,
    );
  });

  it('reports a configured but invalid AI endpoint and a missing Node floor', () => {
    const checks = collectDoctorChecks(
      fakeDeps({
        nodeVersion: '20.1.0',
        hasCommand: () => false,
        aiProvider: () => ({
          baseUrl: 'ftp://invalid.example',
          apiKey: 'secret-key-value',
          model: 'm',
        }),
      }),
    );
    expect(checks.find((check) => check.id === 'node')).toMatchObject({ ok: false });
    expect(checks.find((check) => check.id === 'ffmpeg')).toMatchObject({ ok: false });
    const ai = checks.find((check) => check.id === 'ai-config');
    expect(ai).toMatchObject({ ok: false, capability: 'optional-ai', status: 'fail' });
    expect(JSON.stringify(checks)).not.toContain('secret-key-value');
  });

  it('prints capability groups and a readable summary', () => {
    const { runtime, output } = captureRuntime();
    const checks = collectDoctorChecks(fakeDeps());
    printDoctorReport(runtime, checks, summarizeCapabilities(checks));
    const text = output.join('\n');
    expect(text).toContain('Runtime\n  PASS  Node.js');
    expect(text).toContain('Recording (Chromium)\n  PASS  Chromium');
    expect(text).toContain('Video export (FFmpeg)\n  PASS  FFmpeg');
    expect(text).toContain('SKIP  AI planner endpoint');
    expect(text).toContain(
      'Capabilities: runtime ready · recording ready · export ready · optional AI not configured',
    );
  });
});

describe('doctor --fix planning', () => {
  it('plans Chromium as an automatic repair and FFmpeg/Node as manual steps', () => {
    const deps = fakeDeps();
    const checks = collectDoctorChecks({
      ...deps,
      nodeVersion: '20.1.0',
      hasCommand: () => false,
      checkChromium: () => ({ ok: false, detail: 'missing', hint: 'install it' }),
    });
    const plans = planDoctorFixes(checks, deps);
    expect(plans.find((plan) => plan.checkId === 'chromium')).toMatchObject({
      kind: 'automatic',
      capability: 'recording',
      command: 'node playwright/cli.js install chromium',
    });
    expect(plans.find((plan) => plan.checkId === 'ffmpeg')).toMatchObject({ kind: 'manual' });
    expect(plans.find((plan) => plan.checkId === 'node')).toMatchObject({ kind: 'manual' });
    expect(plans.find((plan) => plan.checkId === 'ai-config')).toBeUndefined();
  });

  it('marks Chromium as manual when the Playwright CLI cannot be resolved', () => {
    const deps = fakeDeps({
      chromiumInstallAvailable: () => null,
      checkChromium: () => ({
        ok: false,
        detail: 'missing',
        hint: 'run npx playwright install chromium',
      }),
    });
    const plans = planDoctorFixes(collectDoctorChecks(deps), deps);
    expect(plans).toEqual([
      {
        checkId: 'chromium',
        capability: 'recording',
        kind: 'manual',
        description: 'Install Playwright Chromium',
        manual: 'run npx playwright install chromium',
      },
    ]);
  });

  it('previews fixes without applying them and reports them in the doctor result', async () => {
    let applied = 0;
    const deps = fakeDeps({
      checkChromium: () => ({ ok: false, detail: 'missing', hint: 'install it' }),
      installChromium: () => {
        applied += 1;
        return { ok: true, message: 'Installed.' };
      },
    });
    const { runtime, output } = captureRuntime();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runDoctor(runtime, undefined, { fix: true }, deps);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    expect(applied).toBe(0);
    const text = output.join('\n');
    expect(text).toContain('Repair preview (no changes applied):');
    expect(text).toMatch(/AUTO\s+\[recording\] Install Playwright Chromium/);
    expect(text).toContain('journey doctor --fix --apply');
    expect(process.exitCode).toBe(1);
  });

  it('applies the Chromium repair and re-checks the capability', async () => {
    let installed = false;
    let installs = 0;
    const deps = fakeDeps({
      checkChromium: () =>
        installed
          ? { ok: true, detail: '/cache/chromium-1260/chrome', hint: 'install' }
          : { ok: false, detail: 'missing', hint: 'install it' },
      installChromium: () => {
        installs += 1;
        installed = true;
        return { ok: true, message: 'Installed Playwright Chromium.' };
      },
    });
    const { runtime, output } = captureRuntime();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runDoctor(runtime, undefined, { fix: true, apply: true }, deps);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    expect(installs).toBe(1);
    const text = output.join('\n');
    expect(text).toContain('Applying: Install Playwright Chromium');
    expect(text).toContain('After repair:');
    expect(text).toMatch(/Capabilities: runtime ready · recording ready · export ready/);
    expect(process.exitCode).toBe(0);
  });

  it('keeps manual steps out of automatic execution and lists them', async () => {
    let installs = 0;
    const deps = fakeDeps({
      hasCommand: (name) => name !== 'ffmpeg' && name !== 'ffprobe',
      installChromium: () => {
        installs += 1;
        return { ok: true, message: 'Installed.' };
      },
    });
    const { runtime, output } = captureRuntime();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await applyDoctorFixes(runtime, planDoctorFixes(collectDoctorChecks(deps), deps), deps);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    expect(installs).toBe(0);
    expect(output.join('\n')).toContain('No automatic repair applies');
  });

  it('refuses --apply without --fix', async () => {
    const { runtime } = captureRuntime();
    await expect(runDoctor(runtime, undefined, { apply: true }, fakeDeps())).rejects.toThrow(
      /--apply requires --fix/,
    );
  });

  it('adds a project capability check for a valid and an invalid project', async () => {
    const dir = tempDir();
    const good = join(dir, 'good.json');
    writeFileSync(
      good,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Doctor project',
        target: { url: 'http://localhost:3000' },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
          { id: 'step-002', action: 'wait', durationMs: 500 },
        ],
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { runtime, output } = captureRuntime();
      await runDoctor(runtime, good, {}, fakeDeps());
      expect(output.join('\n')).toContain('Project\n  PASS  Project');
      expect(process.exitCode).toBe(0);

      const bad = join(dir, 'bad.json');
      writeFileSync(bad, '{"schemaVersion":1}');
      const second = captureRuntime();
      await runDoctor(second.runtime, bad, {}, fakeDeps());
      expect(second.output.join('\n')).toContain('Project\n  FAIL  Project');
      expect(process.exitCode).toBe(1);
    } finally {
      log.mockRestore();
    }
  });
});

describe('default doctor dependencies', () => {
  it('exposes the Playwright Chromium install command without elevation', () => {
    const deps = defaultDoctorDeps();
    const available = deps.chromiumInstallAvailable();
    expect(available?.display).toMatch(/install chromium$/);
    expect(available?.display).not.toMatch(/sudo/i);
  });

  it('reports the real Chromium status shape', () => {
    const check = defaultDoctorDeps().checkChromium();
    expect(typeof check.ok).toBe('boolean');
    expect(typeof check.detail).toBe('string');
    expect(check.hint).toContain('playwright install chromium');
  });
});
