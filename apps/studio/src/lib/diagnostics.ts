import { buildWarnings } from '@shared/diagnostics';
import type {
  ComposeDiagnostics,
  ExportQuality,
  JobResult,
  ProbeDiagnostics,
  RunDetailResponse,
} from '@shared/types';

export interface DiagnosticRow {
  label: string;
  value: string;
}

export interface DiagnosticSection {
  title: string;
  rows: DiagnosticRow[];
}

/** Data the diagnostics panel renders: compact badges, sections and warnings. */
export interface DiagnosticsView {
  badges: string[];
  sections: DiagnosticSection[];
  warnings: string[];
}

export interface DiagnosticsInput {
  /** Result of the job that produced (or re-exported) the shown video. */
  jobResult?: Pick<
    JobResult,
    | 'browserEngine'
    | 'browserEngineRequested'
    | 'browserEngineReason'
    | 'browserEngineProbe'
    | 'browserEngineProbeError'
    | 'compose'
    | 'cacheHit'
    | 'quality'
    | 'format'
    | 'warnings'
    | 'durationMs'
    | 'output'
    | 'frames'
  > | null;
  /** `/api/runs/:id` detail for the shown run. */
  runDetail?: RunDetailResponse | null;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatMs(ms: number): string {
  return `${Math.round(ms)} ms`;
}

function engineLabel(engine: string | undefined): string | undefined {
  if (engine === 'chromium') return 'Chromium';
  if (engine === 'blood') return 'Blood (experimental)';
  return engine;
}

function outcomeLabel(probe: ProbeDiagnostics): string {
  if (probe.supported) return 'passed';
  if (probe.outcome === 'inconclusive') return 'inconclusive';
  if (probe.outcome === 'unsupported') return 'unsupported';
  return 'failed';
}

function checksLabel(probe: ProbeDiagnostics): string | undefined {
  if (probe.checks.length === 0) return undefined;
  const passed = probe.checks.filter((check) => check.ok).length;
  const failed = probe.checks.filter((check) => !check.ok).map((check) => check.name);
  const retried = probe.checks.filter((check) => (check.attempts ?? 1) > 1).length;
  return `${passed}/${probe.checks.length} passed${failed.length > 0 ? ` (failed: ${failed.join(', ')})` : ''}${retried > 0 ? ` · ${retried} retried` : ''}`;
}

function section(title: string, rows: Array<DiagnosticRow | null>): DiagnosticSection | null {
  const present = rows.filter((row): row is DiagnosticRow => row !== null);
  return present.length > 0 ? { title, rows: present } : null;
}

function row(label: string, value: string | undefined | null): DiagnosticRow | null {
  return value === undefined || value === null || value === '' ? null : { label, value };
}

/** Format a probe timestamp only when it parses; malformed metadata is omitted. */
function safeIsoTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function compositionRows(compose: ComposeDiagnostics): Array<DiagnosticRow | null> {
  const total = compose.outputFrames;
  const reusedPercent = total > 0 ? Math.round((compose.framesReused / total) * 100) : 0;
  return [
    row(
      'Composition',
      `${compose.workers} worker${compose.workers === 1 ? '' : 's'} · rendered ${compose.framesRendered}/${total} · reused ${compose.framesReused} (${reusedPercent}%)`,
    ),
    row(
      'Timings',
      `decode ${formatMs(compose.decodeMs)} · draw ${formatMs(compose.drawMs)} · render ${formatMs(compose.renderMs)} · write ${formatMs(compose.writeMs)}`,
    ),
  ];
}

/**
 * Build the diagnostics view from whatever the server returned. Every row is
 * omitted when its value is absent: an old run without a probe never shows a
 * fabricated "passed" check.
 */
export function buildDiagnostics(input: DiagnosticsInput): DiagnosticsView {
  const job = input.jobResult ?? null;
  const run = input.runDetail ?? null;
  const probe = job?.browserEngineProbe ?? run?.browserEngineProbe;
  const probeError = job?.browserEngineProbeError ?? run?.browserEngineProbeError;
  const engine = job?.browserEngine ?? run?.browserEngine;
  const requested = job?.browserEngineRequested ?? run?.browserEngineRequested;
  const reason = job?.browserEngineReason ?? run?.browserEngineReason;
  const compose = job?.compose;
  const quality: ExportQuality | null = job?.quality ?? null;
  const cacheHit = job?.cacheHit;
  const format = job?.format;
  const output = job?.output ?? run?.output;
  const durationMs = job?.durationMs ?? run?.durationMs ?? null;
  const frameCount = run?.frames ?? job?.frames;

  const badges: string[] = [];
  const engineText = engineLabel(engine);
  if (engineText) badges.push(engineText);
  if (quality === 'draft') badges.push('Draft preview');
  else if (quality === 'high') badges.push('High quality');
  else if (quality === 'balanced') badges.push('Balanced quality');
  if (cacheHit === true) badges.push('Cached export');
  if (compose && compose.workers > 1) badges.push(`${compose.workers} workers`);
  if (compose && compose.outputFrames > 0 && compose.framesReused > 0) {
    badges.push(
      `${Math.round((compose.framesReused / compose.outputFrames) * 100)}% frames reused`,
    );
  }

  const sections = [
    section('Run', [
      row('Status', run?.status),
      row(
        'Engine',
        engineText
          ? `${engineText}${requested && requested !== engine ? ` (requested ${requested})` : ''}`
          : undefined,
      ),
      row(
        'Capture time',
        run?.captureDurationMs === undefined ? undefined : formatDurationMs(run.captureDurationMs),
      ),
      row('Frames', frameCount === undefined ? undefined : String(frameCount)),
      row(
        'Recorded size',
        run?.framesBytes === undefined
          ? undefined
          : `${(run.framesBytes / (1024 * 1024)).toFixed(1)} MB`,
      ),
    ]),
    section('Export', [
      row(
        'Format',
        format || quality
          ? `${(format ?? 'mp4').toUpperCase()}${quality ? ` · ${quality} quality` : ''}`
          : undefined,
      ),
      row(
        'Output',
        output
          ? `${output.width}×${output.height} · ${output.fps} fps · ${output.frames} frames`
          : undefined,
      ),
      row('Duration', durationMs === null ? undefined : formatDurationMs(durationMs)),
      row(
        'Result',
        cacheHit === true
          ? 'Reused a cached export (no frames composed)'
          : compose
            ? 'Fresh encode from stored frames'
            : cacheHit === false
              ? 'Fresh encode'
              : undefined,
      ),
      ...(compose ? compositionRows(compose) : []),
    ]),
    section('Engine capability', [
      row(
        'Probe',
        probe
          ? `${outcomeLabel(probe)} · ${probe.source} · probe v${probe.probeVersion}`
          : probeError
            ? 'Failed to complete'
            : undefined,
      ),
      row('Checks', probe ? checksLabel(probe) : undefined),
      row('Browser version', probe?.version ?? undefined),
      row('Probe time', safeIsoTimestamp(probe?.probedAt)),
      row('Probe error', probeError ?? undefined),
      row('Selection reason', reason ?? undefined),
    ]),
  ].filter((value): value is DiagnosticSection => value !== null);

  const warnings = [
    ...new Set([
      ...(job?.warnings ?? []),
      ...buildWarnings({
        status: run?.status,
        failureStage: run?.failureStage,
        error: run?.error,
        probe,
        probeError,
        quality: quality ?? undefined,
        cacheHit,
      }),
    ]),
  ];

  return { badges, sections, warnings };
}
