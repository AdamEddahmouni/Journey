import type { RunManifest } from '@journey/core';
import type { ProbeDiagnostics, RunDetailResponse, RunSummary } from '../shared/types.js';

export { buildWarnings } from '../shared/diagnostics.js';

/**
 * Convert the engine's capability-probe report into the compact Studio shape.
 * Only diagnostic fields are copied; user agent and CDP URL stay out of the UI.
 */
export function toProbeDiagnostics(
  probe: NonNullable<RunManifest['browserEngineProbe']> | null | undefined,
): ProbeDiagnostics | undefined {
  if (!probe) return undefined;
  return {
    engine: probe.engine,
    version: probe.version,
    source: probe.source,
    probeVersion: probe.probeVersion,
    probedAt: probe.probedAt,
    supported: probe.supported,
    ...(probe.outcome === undefined ? {} : { outcome: probe.outcome }),
    checks: probe.checks.map((check) => ({
      name: check.name,
      ok: check.ok,
      ...(check.status === undefined ? {} : { status: check.status }),
      ...(check.detail === undefined ? {} : { detail: check.detail }),
      ...(check.attempts === undefined ? {} : { attempts: check.attempts }),
    })),
  };
}

/** `/api/runs` summary: list facts plus a small engine/probe indicator. */
export function toRunSummary(manifest: RunManifest): RunSummary {
  const probe = manifest.browserEngineProbe;
  return {
    id: manifest.id,
    status: manifest.status,
    createdAt: manifest.createdAt,
    video: manifest.video,
    durationMs: manifest.durationMs,
    frames: manifest.frames,
    ...(manifest.source === undefined ? {} : { source: manifest.source }),
    ...(manifest.browserEngine === undefined ? {} : { browserEngine: manifest.browserEngine }),
    ...(probe === undefined ? {} : { browserEngineProbeSupported: probe.supported }),
    ...(probe?.outcome === undefined ? {} : { browserEngineProbeOutcome: probe.outcome }),
  };
}

/** `/api/runs/:id` detail subset used by the diagnostics panel. */
export function toRunDetail(manifest: RunManifest): RunDetailResponse {
  const probe = toProbeDiagnostics(manifest.browserEngineProbe);
  return {
    id: manifest.id,
    status: manifest.status,
    createdAt: manifest.createdAt,
    ...(manifest.source === undefined ? {} : { source: manifest.source }),
    video: manifest.video,
    durationMs: manifest.durationMs,
    frames: manifest.frames,
    ...(manifest.captureDurationMs === undefined
      ? {}
      : { captureDurationMs: manifest.captureDurationMs }),
    ...(manifest.framesBytes === undefined ? {} : { framesBytes: manifest.framesBytes }),
    ...(manifest.output === undefined ? {} : { output: manifest.output }),
    ...(manifest.browserEngine === undefined ? {} : { browserEngine: manifest.browserEngine }),
    ...(manifest.browserEngineRequested === undefined
      ? {}
      : { browserEngineRequested: manifest.browserEngineRequested }),
    ...(manifest.browserEngineReason === undefined
      ? {}
      : { browserEngineReason: manifest.browserEngineReason }),
    ...(probe === undefined ? {} : { browserEngineProbe: probe }),
    ...(manifest.browserEngineProbeError === undefined
      ? {}
      : { browserEngineProbeError: manifest.browserEngineProbeError }),
    ...(manifest.failureStage === undefined ? {} : { failureStage: manifest.failureStage }),
    ...(manifest.error === undefined ? {} : { error: manifest.error }),
  };
}
