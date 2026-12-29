import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliUsageError } from './ci.js';
import { createProgram } from './index.js';
import { formatVerificationReport, parseVerifyExpectations } from './verify.js';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-verify-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('journey verify', () => {
  it('parses expectations and rejects bad values as usage errors', () => {
    expect(
      parseVerifyExpectations({
        format: 'MP4',
        width: '320',
        height: '180',
        fps: '15',
        duration: '1.5',
        frames: '15',
      }),
    ).toEqual({
      format: 'mp4',
      width: 320,
      height: 180,
      fps: 15,
      durationMs: 1_500,
      frames: 15,
    });
    expect(parseVerifyExpectations({})).toEqual({});
    expect(() => parseVerifyExpectations({ format: 'avi' })).toThrow(CliUsageError);
    expect(() => parseVerifyExpectations({ frames: '2.5' })).toThrow(/positive integer/);
    expect(() => parseVerifyExpectations({ width: '-1' })).toThrow(/positive number/);
  });

  it('formats a failed report with each issue and its result line', () => {
    const lines = formatVerificationReport({
      ok: false,
      file: '/tmp/clip.mp4',
      bytes: 2_447,
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
      codec: 'h264',
      width: 320,
      height: 180,
      fps: 30,
      frames: 30,
      durationMs: 1_000,
      firstFrameMs: 0,
      lastFrameMs: 966.7,
      maxGapMs: 0,
      gaps: [],
      decodeOk: true,
      decodeError: null,
      issues: ['Width is 320px; expected 640px.'],
    });
    expect(lines).toContain('Gaps:    none');
    expect(lines).toContain('Decode:  ok');
    expect(lines).toContain('Result:  FAIL (1 issue(s))');
    expect(lines).toContain('  - Width is 320px; expected 640px.');
  });

  it('rejects a missing video file before probing', async () => {
    await expect(run(['verify', '/definitely/missing/clip.mp4'])).rejects.toThrow(
      /Video file not found/,
    );
  });

  it('rejects an unknown expected format once the file exists', async () => {
    const dir = tempDir();
    const file = join(dir, 'clip.mp4');
    writeFileSync(file, 'placeholder');
    await expect(run(['verify', file, '--format', 'avi'])).rejects.toThrow(/Unknown format/);
  });
});

describe.skipIf(!hasFfmpeg)('journey verify with a real export', () => {
  it('prints a passing JSON report and exits zero', async () => {
    const dir = tempDir();
    const file = join(dir, 'clip.mp4');
    const encoded = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=s=320x180:r=15:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        file,
      ],
      { encoding: 'utf8' },
    );
    expect(encoded.status, encoded.stderr).toBe(0);

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run([
      'verify',
      file,
      '--format',
      'mp4',
      '--width',
      '320',
      '--height',
      '180',
      '--fps',
      '15',
      '--frames',
      '15',
      '--duration',
      '1',
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const report = JSON.parse(String(log.mock.calls[0]?.[0])) as {
      ok: boolean;
      frames: number;
      decodeOk: boolean;
      issues: string[];
    };
    expect(report.ok).toBe(true);
    expect(report.frames).toBe(15);
    expect(report.decodeOk).toBe(true);
    expect(report.issues).toEqual([]);

    log.mockClear();
    await run(['verify', file, '--width', '640']);
    expect(process.exitCode).toBe(1);
    const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
    expect(printed).toContain('Result:  FAIL (1 issue(s))');
    expect(printed).toContain('Width is 320px; expected 640px.');
  }, 60_000);

  it('emits one CI document for pass and mismatch with classified exit codes', async () => {
    const dir = tempDir();
    const file = join(dir, 'clip.mp4');
    const encoded = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=320x180:r=15:d=1',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        file,
      ],
      { encoding: 'utf8' },
    );
    expect(encoded.status, encoded.stderr).toBe(0);

    const writes: string[] = [];
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array): boolean => {
        writes.push(String(chunk));
        return true;
      });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run(['verify', file, '--width', '320', '--ci']);
    expect(process.exitCode).toBe(0);
    expect(writes).toHaveLength(1);
    const passed = JSON.parse(writes[0]!) as {
      schemaVersion: number;
      command: string;
      ok: boolean;
      exitCode: number;
      result: { ok: boolean };
    };
    expect(passed).toMatchObject({
      schemaVersion: 1,
      command: 'verify',
      ok: true,
      exitCode: 0,
      result: { ok: true },
    });

    writes.length = 0;
    await run(['verify', file, '--width', '640', '--ci']);
    expect(process.exitCode).toBe(1);
    expect(writes).toHaveLength(1);
    const failed = JSON.parse(writes[0]!) as {
      ok: boolean;
      exitCode: number;
      error: { kind: string; message: string };
      result: { ok: boolean; issues: string[] };
    };
    expect(failed).toMatchObject({
      ok: false,
      exitCode: 1,
      error: { kind: 'runtime' },
    });
    expect(failed.result.ok).toBe(false);
    expect(failed.result.issues).toContain('Width is 320px; expected 640px.');
    stdout.mockRestore();
  }, 60_000);
});
