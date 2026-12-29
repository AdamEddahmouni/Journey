/**
 * Local phase timings.
 *
 * Every field measures one phase on its own, in whole milliseconds. Phases
 * overlap or repeat across a workflow, so the values are reported separately
 * and never added into a score. These timings stay on this machine: they are
 * written to CLI results and run manifests, never sent anywhere.
 */

export interface PhaseTimings {
  /** Browser cold launch before capture setup. */
  launchMs?: number | undefined;
  /** Discovery inside a planning call; 0 when an existing discovery is reused. */
  discoveryMs?: number | undefined;
  /** Planning work after discovery, including an AI provider request. */
  planningMs?: number | undefined;
  /** Whole planning call: discovery plus planning. */
  planTotalMs?: number | undefined;
  /** Capture phase wall time after launch through frames and timeline written. */
  captureMs?: number | undefined;
  /** Compositor rebuild of frame order, layout and motion plans before rendering. */
  rebuildMs?: number | undefined;
  /**
   * Canvas frame rendering and streaming into the encoder, including encoder
   * backpressure. Sums both passes of a two-pass GIF export.
   */
  renderMs?: number | undefined;
  /**
   * Final encoder flush and close after the last frame is written. Sums both
   * passes of a two-pass GIF export.
   */
  encodeMs?: number | undefined;
  /** Export cache digest and lookup; 0 when the cache is disabled. */
  cacheMs?: number | undefined;
  /** True when export reused an identical cached artifact. */
  cacheHit?: boolean | undefined;
  /** Whole export call: cache lookup, cache copy or compose, manifest update. */
  exportMs?: number | undefined;
}

/** Round a monotonic elapsed interval to whole non-negative milliseconds. */
export function elapsedMs(startedAt: number, endedAt: number = performance.now()): number {
  return Math.max(0, Math.round(endedAt - startedAt));
}
