/**
 * Local phase timings.
 *
 * Every field measures one phase on its own, in whole milliseconds. Phases
 * overlap or repeat across a workflow, so the values are reported separately
 * and never added into a score. These timings stay on this machine: they are
 * written to CLI results and run manifests, never sent anywhere.
 */

import { z } from 'zod';

/** Timings from one `plan()` call. Every field is present. */
export interface PlanTimings {
  /** Discovery inside the call; 0 when an existing discovery is reused. */
  discoveryMs: number;
  /** Planning work after discovery, including an AI provider request. */
  planningMs: number;
  /** Whole planning call: discovery plus planning. */
  planTotalMs: number;
}

/** Timings from one `exportRun()` or recorded compose call. Every field is present. */
export interface ExportTimings {
  /**
   * Cache digest, lookup, verification and copy on a hit; 0 when the cache is
   * disabled.
   */
  cacheMs: number;
  /** True when export reused an identical cached artifact. */
  cacheHit: boolean;
  /**
   * Compositor rebuild of validation, frame order, layout and motion plans
   * before rendering. A cache hit does no rebuild and reports 0.
   */
  rebuildMs: number;
  /**
   * Canvas frame generation (image decode, drawing and pixel read), summed
   * across both passes of a two-pass GIF export. A cache hit reports 0.
   */
  renderMs: number;
  /**
   * Writing raw frames to FFmpeg (including encoder backpressure) and the
   * final flush and close, summed across both GIF passes. A cache hit reports 0.
   */
  encodeMs: number;
  /**
   * Export wall time through the video being ready: cache lookup, cache copy
   * or compose. Excludes the manifest write and the caller callback.
   */
  exportMs: number;
}

/** Timings stored on a run manifest; phases are present only when measured. */
export interface RunTimings {
  /** Browser cold launch before capture setup. */
  launchMs?: number | undefined;
  /** Capture phase wall time after launch through frames and timeline written. */
  captureMs?: number | undefined;
  /**
   * Compositor rebuild before rendering, or the Studio step-edit rebuild when a
   * projected desktop project is saved back into its run.
   */
  rebuildMs?: number | undefined;
  /** Canvas frame generation, summed across both passes of a two-pass GIF export. */
  renderMs?: number | undefined;
  /**
   * Writing raw frames to FFmpeg (including encoder backpressure) and the
   * final flush and close, summed across both GIF passes.
   */
  encodeMs?: number | undefined;
  /** Export cache digest, lookup, verification and copy on a hit. */
  cacheMs?: number | undefined;
  /** True when export reused an identical cached artifact. */
  cacheHit?: boolean | undefined;
  /** Export wall time through the video being ready, excluding manifest write. */
  exportMs?: number | undefined;
}

/** Shape validation for timings read back from run manifests. */
export const runTimingsSchema = z.object({
  launchMs: z.number().nonnegative().optional(),
  captureMs: z.number().nonnegative().optional(),
  rebuildMs: z.number().nonnegative().optional(),
  renderMs: z.number().nonnegative().optional(),
  encodeMs: z.number().nonnegative().optional(),
  cacheMs: z.number().nonnegative().optional(),
  cacheHit: z.boolean().optional(),
  exportMs: z.number().nonnegative().optional(),
});

/** Round a monotonic elapsed interval to whole non-negative milliseconds. */
export function elapsedMs(startedAt: number, endedAt: number = performance.now()): number {
  return Math.max(0, Math.round(endedAt - startedAt));
}
