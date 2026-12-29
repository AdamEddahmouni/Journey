/**
 * Output verification - decode a finished export and check its shape.
 *
 * The encoder reporting success is not enough: a file can exist, be non-empty
 * and still be truncated, have the wrong dimensions or cadence, or contain a
 * gap where a frame was dropped. This module probes the container, decodes
 * every frame with FFmpeg and reports what the file actually contains, plus
 * any mismatch against the expected export settings.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export type MediaContainerFormat = 'mp4' | 'webm' | 'gif';

/** Expected properties of an export; omit a field to skip that comparison. */
export interface MediaExpectations {
  format?: MediaContainerFormat | undefined;
  width?: number | undefined;
  height?: number | undefined;
  fps?: number | undefined;
  /** Expected media length in milliseconds. */
  durationMs?: number | undefined;
  /** Expected number of decoded frames. */
  frames?: number | undefined;
}

export interface MediaGap {
  /** Timestamp of the frame just before the gap, in milliseconds. */
  atMs: number;
  /** Extra wait beyond one regular frame interval, in milliseconds. */
  gapMs: number;
}

export interface MediaVerificationReport {
  ok: boolean;
  file: string;
  bytes: number;
  container: string | null;
  codec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  /** Decoded frame count. */
  frames: number;
  durationMs: number;
  firstFrameMs: number | null;
  lastFrameMs: number | null;
  maxGapMs: number;
  gaps: MediaGap[];
  decodeOk: boolean;
  decodeError: string | null;
  issues: string[];
}

const EXPECTED_MEDIA: Record<MediaContainerFormat, { container: string; codec: string }> = {
  mp4: { container: 'mp4', codec: 'h264' },
  webm: { container: 'webm', codec: 'vp9' },
  gif: { container: 'gif', codec: 'gif' },
};

const PROBE_ARGS = [
  '-v',
  'error',
  '-select_streams',
  'v:0',
  '-show_frames',
  '-show_streams',
  '-show_format',
  '-print_format',
  'json',
  '-show_entries',
  'stream=codec_name,codec_type,width,height,r_frame_rate,avg_frame_rate,duration:format=format_name,duration,size:frame=best_effort_timestamp_time,pts_time',
];

interface ProbeFrame {
  best_effort_timestamp_time?: string;
  pts_time?: string;
}

interface ProbeStream {
  codec_name?: string;
  codec_type?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; size?: string };
  frames?: ProbeFrame[];
}

interface ToolResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runTool(command: string, args: string[]): ToolResult {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error(`${command} is not installed or not on PATH.`);
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function parseRate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const [numeratorText, denominatorText] = value.split('/');
  const numerator = Number(numeratorText);
  const denominator = denominatorText === undefined ? 1 : Number(denominatorText);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  const rate = numerator / denominator;
  return rate > 0 ? Math.round(rate * 1_000) / 1_000 : null;
}

function positiveNumber(value: unknown): number | null {
  const parsed =
    typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The Journey export format whose container and codec match, or null. */
function journeyFormatOf(
  container: string | null,
  codec: string | null,
): MediaContainerFormat | null {
  if (container === null || codec === null) return null;
  const names = container.split(',');
  for (const format of Object.keys(EXPECTED_MEDIA) as MediaContainerFormat[]) {
    const expected = EXPECTED_MEDIA[format];
    if (names.includes(expected.container) && codec === expected.codec) return format;
  }
  return null;
}

/** Median interval between consecutive decoded frames; undefined without a pair. */
function medianFrameInterval(timestampsMs: readonly number[]): number | undefined {
  const intervals: number[] = [];
  for (let index = 1; index < timestampsMs.length; index += 1) {
    const delta = timestampsMs[index]! - timestampsMs[index - 1]!;
    if (delta > 0) intervals.push(delta);
  }
  if (intervals.length === 0) return undefined;
  intervals.sort((left, right) => left - right);
  const middle = Math.floor(intervals.length / 2);
  return intervals.length % 2 === 1
    ? intervals[middle]
    : (intervals[middle - 1]! + intervals[middle]!) / 2;
}

/**
 * Find waits between decoded frames that are longer than 1.5 regular frame
 * intervals. The reported gap is the extra wait beyond one interval.
 */
export function frameGaps(
  timestampsMs: readonly number[],
  frameIntervalMs: number | undefined,
): { gaps: MediaGap[]; maxGapMs: number } {
  if (frameIntervalMs === undefined || frameIntervalMs <= 0) return { gaps: [], maxGapMs: 0 };
  const threshold = frameIntervalMs * 1.5;
  const gaps: MediaGap[] = [];
  for (let index = 1; index < timestampsMs.length; index += 1) {
    const previous = timestampsMs[index - 1]!;
    const delta = timestampsMs[index]! - previous;
    if (delta > threshold) {
      gaps.push({ atMs: roundMs(previous), gapMs: roundMs(delta - frameIntervalMs) });
    }
  }
  const maxGapMs = gaps.reduce((max, gap) => Math.max(max, gap.gapMs), 0);
  return { gaps, maxGapMs };
}

/**
 * Decode one finished media file and report its properties, timing and any
 * mismatch against `expectations`. Missing files and missing FFmpeg tools
 * throw; a file that cannot be read or decoded is a failed report.
 */
export function verifyMediaOutput(
  fileInput: string,
  expectations: MediaExpectations = {},
): MediaVerificationReport {
  const file = resolve(fileInput);
  if (!existsSync(file)) throw new Error(`Media file not found: ${file}.`);
  const bytes = statSync(file).size;
  const base: MediaVerificationReport = {
    ok: false,
    file,
    bytes,
    container: null,
    codec: null,
    width: null,
    height: null,
    fps: null,
    frames: 0,
    durationMs: 0,
    firstFrameMs: null,
    lastFrameMs: null,
    maxGapMs: 0,
    gaps: [],
    decodeOk: false,
    decodeError: null,
    issues: [],
  };

  const probe = runTool('ffprobe', [...PROBE_ARGS, file]);
  let parsed: ProbeOutput | undefined;
  if (probe.status === 0) {
    try {
      parsed = JSON.parse(probe.stdout) as ProbeOutput;
    } catch {
      parsed = undefined;
    }
  }
  if (parsed === undefined) {
    const detail =
      probe.stderr.trim() || `ffprobe exited with code ${String(probe.status ?? 'unknown')}`;
    return {
      ...base,
      decodeError: 'Not decoded: FFprobe could not read the file.',
      issues: [`FFprobe could not read the file: ${detail}`],
    };
  }

  const stream = parsed.streams?.[0];
  const format = parsed.format;
  const container = format?.format_name ?? null;
  const codec = stream?.codec_name ?? null;
  const width = positiveNumber(stream?.width);
  const height = positiveNumber(stream?.height);
  const fps = parseRate(stream?.r_frame_rate) ?? parseRate(stream?.avg_frame_rate);
  const durationSeconds =
    positiveNumber(format?.duration) ?? positiveNumber(stream?.duration) ?? null;

  const timestampsMs: number[] = [];
  for (const frame of parsed.frames ?? []) {
    const value = frame.best_effort_timestamp_time ?? frame.pts_time;
    if (value === undefined) continue;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) timestampsMs.push(seconds * 1_000);
  }
  timestampsMs.sort((left, right) => left - right);
  const frames = timestampsMs.length;
  const intervalMs =
    expectations.fps !== undefined && expectations.fps > 0
      ? 1_000 / expectations.fps
      : fps !== null
        ? 1_000 / fps
        : medianFrameInterval(timestampsMs);
  const firstFrameMs = frames > 0 ? roundMs(timestampsMs[0]!) : null;
  const lastFrameMs = frames > 0 ? roundMs(timestampsMs[frames - 1]!) : null;
  const durationMs =
    durationSeconds !== null
      ? Math.round(durationSeconds * 1_000)
      : intervalMs !== undefined && lastFrameMs !== null
        ? Math.round(lastFrameMs + intervalMs)
        : 0;
  const { gaps, maxGapMs } = frameGaps(timestampsMs, intervalMs);

  const hasVideoStream = stream !== undefined && codec !== null;
  let decodeOk = false;
  let decodeError: string | null;
  if (hasVideoStream) {
    const decode = runTool('ffmpeg', [
      '-v',
      'error',
      '-xerror',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-f',
      'null',
      '-',
    ]);
    decodeOk = decode.status === 0;
    decodeError = decodeOk
      ? null
      : decode.stderr.trim().slice(-2_000) ||
        `ffmpeg exited with code ${String(decode.status ?? 'unknown')}`;
  } else {
    decodeError = 'Not decoded: no video stream was found.';
  }

  const detectedFormat = journeyFormatOf(container, codec);
  const issues: string[] = [];
  if (!hasVideoStream) {
    issues.push('No video stream found.');
  } else if (expectations.format !== undefined) {
    const expected = EXPECTED_MEDIA[expectations.format];
    if (container === null) {
      issues.push(`Container name is missing; expected ${expectations.format}.`);
    } else if (!container.split(',').includes(expected.container)) {
      issues.push(`Container is "${container}"; expected ${expectations.format}.`);
    }
    if (codec !== expected.codec) {
      issues.push(`Codec is ${codec}; expected ${expected.codec} for ${expectations.format}.`);
    }
  } else if (detectedFormat === null) {
    issues.push(
      `File is not a Journey video output (${container ?? 'unknown container'} / ${codec ?? 'no video codec'}); expected mp4 (h264), webm (vp9) or gif.`,
    );
  }
  if (width === null) issues.push('Video width is missing.');
  else if (expectations.width !== undefined && width !== expectations.width) {
    issues.push(`Width is ${width}px; expected ${expectations.width}px.`);
  }
  if (height === null) issues.push('Video height is missing.');
  else if (expectations.height !== undefined && height !== expectations.height) {
    issues.push(`Height is ${height}px; expected ${expectations.height}px.`);
  }
  if (expectations.fps !== undefined) {
    if (fps === null) {
      issues.push(`Frame rate is missing; expected ${expectations.fps} fps.`);
    } else if (Math.abs(fps - expectations.fps) > 0.01) {
      issues.push(`Frame rate is ${fps} fps; expected ${expectations.fps} fps.`);
    }
  }
  if (frames === 0) {
    issues.push('No video frames could be read.');
  } else {
    if (expectations.frames !== undefined && frames !== expectations.frames) {
      issues.push(`Decoded ${frames} frame(s); expected ${expectations.frames}.`);
    }
    if (firstFrameMs !== null && intervalMs !== undefined && firstFrameMs > intervalMs + 5) {
      issues.push(`First frame starts at ${firstFrameMs} ms instead of 0 ms.`);
    }
  }
  if (expectations.durationMs !== undefined) {
    if (durationMs === 0) {
      issues.push(
        `Duration metadata is missing; expected ${Math.round(expectations.durationMs)} ms.`,
      );
    } else {
      const tolerance =
        detectedFormat === 'gif' || expectations.format === 'gif'
          ? 100
          : intervalMs !== undefined
            ? intervalMs + 10
            : 100;
      if (Math.abs(durationMs - expectations.durationMs) > tolerance) {
        issues.push(
          `Duration is ${durationMs} ms; expected ${Math.round(expectations.durationMs)} ms.`,
        );
      }
    }
  }
  if (lastFrameMs !== null && intervalMs !== undefined && durationMs > 0) {
    const trailing = durationMs - (lastFrameMs + intervalMs);
    if (trailing > intervalMs * 0.5 + 5) {
      issues.push(`Last frame is ${roundMs(trailing)} ms short of the reported duration.`);
    }
  }
  if (gaps.length > 0) {
    const largest = gaps.reduce((best, gap) => (gap.gapMs > best.gapMs ? gap : best));
    issues.push(
      `Found ${gaps.length} frame gap(s); largest is ${largest.gapMs} ms at ${largest.atMs} ms.`,
    );
  }
  if (hasVideoStream && !decodeOk) {
    issues.push(`Full decode failed: ${decodeError ?? 'unknown error'}`);
  }

  return {
    ok: issues.length === 0,
    file,
    bytes,
    container,
    codec,
    width,
    height,
    fps,
    frames,
    durationMs,
    firstFrameMs,
    lastFrameMs,
    maxGapMs,
    gaps,
    decodeOk,
    decodeError,
    issues,
  };
}
