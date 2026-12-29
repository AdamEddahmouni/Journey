/**
 * Preflight checks before capture or export.
 *
 * A recording or export that cannot succeed should fail before it creates
 * artifacts, launches a browser or starts an encoder, with a message that
 * names the dependency and the fix. The probes are injectable so the decision
 * logic can be tested without changing the machine's PATH or disk state.
 */

import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, statfsSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { MIN_FREE_DISK_BYTES } from './capture/index.js';
import { checkChromium, type ChromiumCheck } from './doctor.js';

export type PreflightCheckId =
  'chromium' | 'ffmpeg' | 'ffprobe' | 'ffmpeg-match' | 'output' | 'disk';

export interface PreflightCheck {
  id: PreflightCheckId;
  ok: boolean;
  message: string;
  hint?: string | undefined;
}

export interface PreflightResult {
  ok: boolean;
  checks: PreflightCheck[];
}

export interface VersionProbeResult {
  available: boolean;
  version: string | null;
  detail?: string | undefined;
}

export interface OutputProbeResult {
  ok: boolean;
  detail: string;
}

export interface PreflightProbes {
  chromium(): ChromiumCheck;
  commandVersion(command: 'ffmpeg' | 'ffprobe'): VersionProbeResult;
  /** `directory` means the path receives a run directory; `file` a video. */
  outputWritable(path: string, kind: 'directory' | 'file'): OutputProbeResult;
  freeDiskBytes(path: string): number | null;
}

export interface PreflightOptions {
  mode: 'record' | 'export';
  /** Runs directory for `record`; output video file for `export`. */
  outputPath: string;
  /** Whether FFmpeg/ffprobe are needed; defaults to true for export. */
  needsExport?: boolean | undefined;
}

/** A failed preflight decision, carrying every failed check. */
export class PreflightError extends Error {
  override name = 'PreflightError';
  readonly checks: PreflightCheck[];

  constructor(message: string, checks: PreflightCheck[]) {
    super(message);
    this.checks = checks;
  }
}

/**
 * Resolve an output path and confine it to the workspace, home or temp
 * directory. The CLI, SDK and Studio write runs and exports under these
 * roots; rejecting other locations keeps a project or script from naming
 * arbitrary filesystem locations. The explicit startsWith checks also give
 * static analyzers a normalized-path barrier before filesystem probes.
 */
export function resolveOutputPath(input: string): string {
  if (input.length === 0 || input.includes('\0')) {
    throw new Error('Output path must not be empty or contain a null byte.');
  }
  const resolved = resolve(input);
  const workspace = resolve(process.cwd());
  if (resolved.startsWith(workspace + sep)) return resolved;
  if (resolved === workspace) return workspace;
  const home = resolve(homedir());
  if (resolved.startsWith(home + sep)) return resolved;
  if (resolved === home) return home;
  const temp = resolve(tmpdir());
  if (resolved.startsWith(temp + sep)) return resolved;
  if (resolved === temp) return temp;
  throw new Error(`Output path must be inside the workspace, home or temp directory: ${resolved}`);
}

/** Nearest existing ancestor (or the path itself), for write/space probes. */
export function nearestExistingPath(path: string): string {
  let current = resolveOutputPath(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function defaultCommandVersion(command: 'ffmpeg' | 'ffprobe'): VersionProbeResult {
  const result = spawnSync(command, ['-version'], {
    encoding: 'utf8',
    timeout: 5_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    return {
      available: false,
      version: null,
      detail: result.error?.message ?? `exit code ${result.status ?? 'unknown'}`,
    };
  }
  const match = new RegExp(`^${command} version (\\S+)`, 'm').exec(result.stdout ?? '');
  if (!match?.[1]) {
    return { available: false, version: null, detail: 'version output not recognized' };
  }
  return { available: true, version: match[1] };
}

function defaultOutputWritable(path: string, kind: 'directory' | 'file'): OutputProbeResult {
  let target: string;
  try {
    target = resolveOutputPath(path);
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (existsSync(target)) {
    try {
      const stats = statSync(target);
      if (kind === 'file' && stats.isDirectory()) {
        return { ok: false, detail: `${target} is a directory; choose a video file path.` };
      }
      if (kind === 'directory' && !stats.isDirectory()) {
        return { ok: false, detail: `${target} exists and is not a directory.` };
      }
      accessSync(target, fsConstants.W_OK);
      return { ok: true, detail: target };
    } catch (error) {
      return {
        ok: false,
        detail: `${target} is not writable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const ancestor = nearestExistingPath(target);
  try {
    if (!statSync(ancestor).isDirectory()) {
      return { ok: false, detail: `${ancestor} is not a directory.` };
    }
    accessSync(ancestor, fsConstants.W_OK);
    return { ok: true, detail: `${target} (under ${ancestor})` };
  } catch (error) {
    return {
      ok: false,
      detail: `Cannot write ${target}: ${ancestor} is not writable (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
}

function defaultFreeDiskBytes(path: string): number | null {
  try {
    const stats = statfsSync(nearestExistingPath(path));
    return stats.bavail * stats.bsize;
  } catch {
    // A filesystem that cannot report free space must not block the run.
    return null;
  }
}

export const DEFAULT_PREFLIGHT_PROBES: PreflightProbes = {
  chromium: () => checkChromium(),
  commandVersion: defaultCommandVersion,
  outputWritable: defaultOutputWritable,
  freeDiskBytes: defaultFreeDiskBytes,
};

const mb = (bytes: number): number => Math.round(bytes / (1024 * 1024));

/**
 * Evaluate every readiness check and return all results. Never throws for a
 * failed probe: each unavailable capability becomes a failed check.
 */
export function runPreflight(
  options: PreflightOptions,
  probes: Partial<PreflightProbes> = {},
): PreflightResult {
  const probe: PreflightProbes = { ...DEFAULT_PREFLIGHT_PROBES, ...probes };
  const needsExport = options.needsExport ?? options.mode === 'export';
  const checks: PreflightCheck[] = [];

  if (options.mode === 'record') {
    const chromium = probe.chromium();
    if (chromium.ok) {
      checks.push({
        id: 'chromium',
        ok: true,
        message: `Chromium for Playwright is available (${chromium.detail}).`,
      });
    } else if (chromium.otherInstalled && chromium.otherInstalled.length > 0) {
      checks.push({
        id: 'chromium',
        ok: false,
        message: `Playwright expects ${chromium.expected ?? 'a different Chromium build'}, but found ${chromium.otherInstalled.join(', ')}. The installed browser does not match this Playwright version.`,
        hint: chromium.hint,
      });
    } else {
      checks.push({
        id: 'chromium',
        ok: false,
        message: `Chromium for Playwright is not installed (${chromium.detail}).`,
        hint: chromium.hint,
      });
    }
  }

  let ffmpegVersion: string | null = null;
  let ffprobeVersion: string | null = null;
  if (needsExport) {
    const ffmpeg = probe.commandVersion('ffmpeg');
    if (ffmpeg.available && ffmpeg.version) {
      ffmpegVersion = ffmpeg.version;
      checks.push({ id: 'ffmpeg', ok: true, message: `FFmpeg ${ffmpeg.version} is available.` });
    } else {
      checks.push({
        id: 'ffmpeg',
        ok: false,
        message: `FFmpeg was not found on PATH${ffmpeg.detail ? ` (${ffmpeg.detail})` : ''}.`,
        hint: 'Install FFmpeg and ffprobe from the same installation, then reopen the terminal: https://ffmpeg.org/download.html',
      });
    }
    const ffprobe = probe.commandVersion('ffprobe');
    if (ffprobe.available && ffprobe.version) {
      ffprobeVersion = ffprobe.version;
      checks.push({ id: 'ffprobe', ok: true, message: `ffprobe ${ffprobe.version} is available.` });
    } else {
      checks.push({
        id: 'ffprobe',
        ok: false,
        message: `ffprobe was not found on PATH${ffprobe.detail ? ` (${ffprobe.detail})` : ''}.`,
        hint: 'ffprobe ships with FFmpeg; add the same FFmpeg bin directory to PATH.',
      });
    }
    if (ffmpegVersion && ffprobeVersion && ffmpegVersion !== ffprobeVersion) {
      checks.push({
        id: 'ffmpeg-match',
        ok: false,
        message: `FFmpeg ${ffmpegVersion} and ffprobe ${ffprobeVersion} are different versions.`,
        hint: 'Use matching ffmpeg and ffprobe builds from the same installation on PATH.',
      });
    }
  }

  const output = probe.outputWritable(
    options.outputPath,
    options.mode === 'record' ? 'directory' : 'file',
  );
  checks.push(
    output.ok
      ? { id: 'output', ok: true, message: `Output is writable: ${output.detail}.` }
      : {
          id: 'output',
          ok: false,
          message: `Output is not writable: ${output.detail}`,
          hint: 'Choose another --out path or fix the folder permissions.',
        },
  );

  const free = probe.freeDiskBytes(options.outputPath);
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    let diskLocation = options.outputPath;
    try {
      diskLocation = nearestExistingPath(options.outputPath);
    } catch {
      // An invalid output path is already reported by the output check.
    }
    checks.push({
      id: 'disk',
      ok: false,
      message: `Only ${mb(free)} MB free at ${diskLocation}; at least ${mb(MIN_FREE_DISK_BYTES)} MB is required.`,
      hint: 'Free disk space or choose an output directory on another volume.',
    });
  } else {
    checks.push({
      id: 'disk',
      ok: true,
      message:
        free === null
          ? 'Free disk space could not be measured; continuing.'
          : `${mb(free)} MB free is enough for capture and export.`,
    });
  }

  return { ok: checks.every((check) => check.ok), checks };
}

/** Throw a PreflightError listing every failed check and its fix. */
export function assertPreflight(
  options: PreflightOptions,
  probes: Partial<PreflightProbes> = {},
): void {
  const result = runPreflight(options, probes);
  if (result.ok) return;
  const failed = result.checks.filter((check) => !check.ok);
  const lines = [
    `Preflight failed before ${options.mode === 'record' ? 'recording' : 'export'}:`,
    ...failed.map((check) => `- ${check.message}${check.hint ? ` Fix: ${check.hint}` : ''}`),
  ];
  throw new PreflightError(lines.join('\n'), result.checks);
}
