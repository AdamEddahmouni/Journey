import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChromiumCheck } from './doctor.js';
import {
  assertPreflight,
  nearestExistingPath,
  PreflightError,
  resolveOutputPath,
  runPreflight,
  type PreflightProbes,
} from './preflight.js';

const dirs: string[] = [];

function tempDir(prefix = 'journey-preflight-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GB = 1024 * 1024 * 1024;

function goodChromium(): ChromiumCheck {
  return { ok: true, detail: '/cache/chromium-1260/chrome', hint: 'install it' };
}

function probes(overrides: Partial<PreflightProbes> = {}): PreflightProbes {
  return {
    chromium: () => goodChromium(),
    commandVersion: (command) => ({
      available: true,
      version: command === 'ffmpeg' ? '6.1.1' : '6.1.1',
    }),
    outputWritable: () => ({ ok: true, detail: '/tmp/runs' }),
    freeDiskBytes: () => 2 * GB,
    ...overrides,
  };
}

describe('preflight checks', () => {
  it('passes a ready recording environment', () => {
    const result = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: true },
      probes(),
    );
    expect(result.ok).toBe(true);
    expect(result.checks.map((check) => check.id)).toEqual([
      'chromium',
      'ffmpeg',
      'ffprobe',
      'output',
      'disk',
    ]);
  });

  it('does not require FFmpeg for a capture-only recording', () => {
    let asked = 0;
    const result = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: false },
      probes({
        commandVersion: () => {
          asked += 1;
          return { available: true, version: '6.1.1' };
        },
      }),
    );
    expect(result.ok).toBe(true);
    expect(asked).toBe(0);
    expect(result.checks.some((check) => check.id === 'ffmpeg')).toBe(false);
  });

  it('reports a missing Chromium with the repair hint', () => {
    const result = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: false },
      probes({
        chromium: () => ({
          ok: false,
          detail: '/cache/chromium-1260/chrome',
          hint: 'Install it with: journey doctor --fix --apply',
        }),
      }),
    );
    expect(result.ok).toBe(false);
    const chromium = result.checks.find((check) => check.id === 'chromium');
    expect(chromium).toMatchObject({ ok: false });
    expect(chromium?.message).toMatch(/Chromium for Playwright is not installed/);
    expect(chromium?.hint).toMatch(/doctor --fix --apply/);
  });

  it('reports a mismatched Playwright browser build instead of a generic miss', () => {
    const result = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: false },
      probes({
        chromium: () => ({
          ok: false,
          detail: '/cache/chromium-1270/chrome',
          hint: 'reinstall',
          expected: 'chromium-1270',
          otherInstalled: ['chromium-1260'],
        }),
      }),
    );
    const chromium = result.checks.find((check) => check.id === 'chromium');
    expect(chromium?.message).toMatch(/Playwright expects chromium-1270, but found chromium-1260/);
  });

  it('reports missing FFmpeg and ffprobe', () => {
    const result = runPreflight(
      { mode: 'export', outputPath: '/tmp/out.mp4' },
      probes({
        commandVersion: () => ({ available: false, version: null, detail: 'spawn ffmpeg ENOENT' }),
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.id === 'ffmpeg')).toMatchObject({ ok: false });
    expect(result.checks.find((check) => check.id === 'ffprobe')).toMatchObject({ ok: false });
    expect(result.checks.find((check) => check.id === 'ffmpeg')?.message).toMatch(/FFmpeg/);
  });

  it('reports mismatched FFmpeg and ffprobe versions', () => {
    const result = runPreflight(
      { mode: 'export', outputPath: '/tmp/out.mp4' },
      probes({
        commandVersion: (command) => ({
          available: true,
          version: command === 'ffmpeg' ? '6.1.1' : '7.0.2',
        }),
      }),
    );
    expect(result.ok).toBe(false);
    const match = result.checks.find((check) => check.id === 'ffmpeg-match');
    expect(match?.ok).toBe(false);
    expect(match?.message).toMatch(/FFmpeg 6\.1\.1 and ffprobe 7\.0\.2 are different versions/);
  });

  it('reports an unwritable or wrong-type output path', () => {
    const result = runPreflight(
      { mode: 'export', outputPath: '/read-only/out.mp4' },
      probes({
        outputWritable: () => ({ ok: false, detail: '/read-only is not writable.' }),
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.id === 'output')).toMatchObject({ ok: false });
    expect(result.checks.find((check) => check.id === 'output')?.hint).toMatch(/--out/);
  });

  it('reports insufficient disk space and accepts an unmeasurable volume', () => {
    const low = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: false },
      probes({ freeDiskBytes: () => 100 * 1024 * 1024 }),
    );
    expect(low.ok).toBe(false);
    expect(low.checks.find((check) => check.id === 'disk')?.message).toMatch(
      /Only 100 MB free.*at least 512 MB/,
    );
    const unknown = runPreflight(
      { mode: 'record', outputPath: '/tmp/runs', needsExport: false },
      probes({ freeDiskBytes: () => null }),
    );
    expect(unknown.ok).toBe(true);
    expect(unknown.checks.find((check) => check.id === 'disk')?.message).toMatch(
      /could not be measured/,
    );
  });

  it('throws one PreflightError listing every failed check and its fix', () => {
    const failing = probes({
      chromium: () => ({ ok: false, detail: 'missing', hint: 'run the repair' }),
      freeDiskBytes: () => 10 * 1024 * 1024,
    });
    try {
      assertPreflight({ mode: 'record', outputPath: '/tmp/runs', needsExport: false }, failing);
      expect.unreachable('assertPreflight should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(PreflightError);
      const preflight = error as PreflightError;
      expect(preflight.checks.filter((check) => !check.ok).length).toBeGreaterThanOrEqual(2);
      expect(preflight.message).toMatch(/^Preflight failed before recording:/);
      expect(preflight.message).toMatch(/Chromium for Playwright/);
      expect(preflight.message).toMatch(/Fix: run the repair/);
    }
  });

  it('finds the nearest existing ancestor for nested output paths', () => {
    const dir = tempDir('journey-preflight space ünicode-');
    const nested = join(dir, 'not', 'created', 'yet');
    expect(nearestExistingPath(nested)).toBe(dir);
  });

  it('confines output paths to the workspace, home or temp roots', () => {
    const dir = tempDir();
    expect(resolveOutputPath(join(dir, 'nested'))).toBe(join(dir, 'nested'));
    expect(resolveOutputPath('relative-output')).toBe(resolve('relative-output'));
    expect(() => resolveOutputPath('')).toThrow(/must not be empty/);
    expect(() => resolveOutputPath('bad\0path')).toThrow(/null byte/);
    if (process.platform !== 'win32') {
      expect(() => resolveOutputPath('/var/journey-outside-allowed-roots')).toThrow(
        /inside the workspace, home or temp/,
      );
    }
  });

  it('accepts an output directory with spaces and Unicode using the real probe', () => {
    const dir = tempDir('journey-preflight space ünicode-');
    const runs = join(dir, 'runs output ü');
    mkdirSync(runs);
    // Only the real output probe is exercised; the tool probes are stubbed so
    // this decision stays independent of installed Chromium or FFmpeg.
    const result = runPreflight(
      { mode: 'record', outputPath: runs, needsExport: false },
      {
        chromium: () => goodChromium(),
        freeDiskBytes: () => 2 * GB,
      },
    );
    expect(result.ok).toBe(true);
    expect(result.checks.find((check) => check.id === 'output')?.ok).toBe(true);
  });

  it('rejects a recording output path that is an existing file', () => {
    const dir = tempDir();
    const file = join(dir, 'not-a-directory');
    writeFileSync(file, 'x');
    const result = runPreflight(
      { mode: 'record', outputPath: file, needsExport: false },
      {
        chromium: () => goodChromium(),
        freeDiskBytes: () => 2 * GB,
      },
    );
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.id === 'output')?.message).toMatch(
      /exists and is not a directory/,
    );
  });
});
