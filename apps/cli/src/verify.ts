/**
 * `journey verify <file>` - decode a finished export and check its shape.
 *
 * A thin command shell over `verifyMediaOutput` in `@journey/core`: the
 * command parses expectations, prints the report and uses the normal runtime
 * outcome so CI mode gets one JSON document and a classified exit code.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  verifyMediaOutput,
  type MediaContainerFormat,
  type MediaExpectations,
  type MediaVerificationReport,
} from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

interface VerifyOptions {
  format?: string | undefined;
  width?: string | undefined;
  height?: string | undefined;
  fps?: string | undefined;
  duration?: string | undefined;
  frames?: string | undefined;
  json?: boolean | undefined;
}

function parseFormat(value: string | undefined): MediaContainerFormat | undefined {
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase();
  if (normalized === 'mp4' || normalized === 'webm' || normalized === 'gif') return normalized;
  throw new CliUsageError(`Unknown format "${value}". Use mp4, webm or gif.`);
}

function parsePositiveNumber(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new CliUsageError(`${label} must be a positive number, got "${value}".`);
  }
  return parsed;
}

function parsePositiveInteger(value: string | undefined, label: string): number | undefined {
  const parsed = parsePositiveNumber(value, label);
  if (parsed !== undefined && !Number.isInteger(parsed)) {
    throw new CliUsageError(`${label} must be a positive integer, got "${value}".`);
  }
  return parsed;
}

/** Turn CLI option strings into core expectations; throws CliUsageError on bad input. */
export function parseVerifyExpectations(options: VerifyOptions): MediaExpectations {
  const format = parseFormat(options.format);
  const width = parsePositiveInteger(options.width, '--width');
  const height = parsePositiveInteger(options.height, '--height');
  const fps = parsePositiveNumber(options.fps, '--fps');
  const duration = parsePositiveNumber(options.duration, '--duration');
  const frames = parsePositiveInteger(options.frames, '--frames');
  return {
    ...(format === undefined ? {} : { format }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(fps === undefined ? {} : { fps }),
    ...(duration === undefined ? {} : { durationMs: duration * 1_000 }),
    ...(frames === undefined ? {} : { frames }),
  };
}

/** Human-readable report lines, shared by human output and non-CI --json users. */
export function formatVerificationReport(report: MediaVerificationReport): string[] {
  const lines = [
    `File:    ${report.file} (${report.bytes} bytes)`,
    `Media:   ${report.container ?? 'unknown'} / ${report.codec ?? 'unknown'} / ${report.width ?? '?'}x${report.height ?? '?'} / ${report.fps ?? '?'} fps`,
    `Frames:  ${report.frames} decoded, ${report.durationMs} ms, first ${report.firstFrameMs ?? '?'} ms, last ${report.lastFrameMs ?? '?'} ms`,
    `Gaps:    ${report.gaps.length === 0 ? 'none' : `${report.gaps.length} (max ${report.maxGapMs} ms)`}`,
    `Decode:  ${report.decodeOk ? 'ok' : `FAILED (${report.decodeError ?? 'unknown error'})`}`,
    `Result:  ${report.ok ? 'pass' : `FAIL (${report.issues.length} issue(s))`}`,
  ];
  for (const issue of report.issues) lines.push(`  - ${issue}`);
  return lines;
}

export function registerVerifyCommands(program: Command, runtime: CliRuntime): void {
  program
    .command('verify <file>')
    .description('Decode a finished video and verify its dimensions, cadence, duration and frames')
    .option('--format <format>', 'expected container: mp4, webm or gif')
    .option('--width <pixels>', 'expected video width')
    .option('--height <pixels>', 'expected video height')
    .option('--fps <fps>', 'expected output frame rate')
    .option('--duration <seconds>', 'expected media length in seconds')
    .option('--frames <count>', 'expected decoded frame count')
    .option('--json', 'print the verification report as JSON')
    .action((file: string, options: VerifyOptions) => {
      const path = resolve(file);
      if (!existsSync(path)) throw new CliUsageError(`Video file not found: ${path}.`);
      const expectations = parseVerifyExpectations(options);
      const report = verifyMediaOutput(path, expectations);
      if (options.json && !runtime.ci) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        for (const line of formatVerificationReport(report)) runtime.info(line);
      }
      if (report.ok) {
        runtime.report('verify', { ok: true, result: report });
        return;
      }
      runtime.report('verify', {
        ok: false,
        error: new Error(`Output verification failed with ${report.issues.length} issue(s).`),
        result: report,
      });
    });
}
