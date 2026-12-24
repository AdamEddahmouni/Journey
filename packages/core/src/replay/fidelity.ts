/**
 * Replay fidelity - how closely a re-export reproduces the original recording.
 *
 * Replay re-renders a run from the frames and timeline stored on disk. It is
 * expected to reproduce the original export, but not bit for bit: the video is
 * lossy, so decoding and re-encoding always introduces small differences. This
 * module makes that difference measurable instead of implicit.
 *
 * Per frame pair (same size, RGB), the score is the mean absolute channel
 * difference normalized to 0..1 (0 = identical, 1 = every channel opposite).
 * It is simple, dependency-free and directly interpretable, and a structural
 * drift (a shifted frame, a different motion profile) dominates codec noise by
 * orders of magnitude - which is what the tolerance below relies on.
 */

export interface FrameDrift {
  /** Mean absolute channel difference over the frame, normalized to 0..1. */
  meanAbsDiff: number;
  /** Share of pixels with at least one channel differing by more than the threshold. */
  changedPixels: number;
}

/**
 * A channel difference above this counts a pixel as changed. 16/255 is well
 * above codec rounding noise and below anything a viewer would call visible.
 */
export const CHANGED_PIXEL_THRESHOLD = 16;

/**
 * Drift for one decoded frame pair. Both frames are raw RGB bytes (three per
 * pixel) of the same size; mismatched input is a programming error, not a
 * score of 1.
 */
export function frameDrift(
  original: Uint8Array,
  replay: Uint8Array,
  changedThreshold: number = CHANGED_PIXEL_THRESHOLD,
): FrameDrift {
  if (original.length !== replay.length) {
    throw new Error(
      `Frame size mismatch: original ${original.length} bytes, replay ${replay.length} bytes.`,
    );
  }
  if (original.length === 0 || original.length % 3 !== 0) {
    throw new Error(
      `Expected non-empty RGB frames (a multiple of 3 bytes), got ${original.length}.`,
    );
  }

  let totalDifference = 0;
  let changed = 0;
  for (let offset = 0; offset < original.length; offset += 3) {
    const red = Math.abs(original[offset]! - replay[offset]!);
    const green = Math.abs(original[offset + 1]! - replay[offset + 1]!);
    const blue = Math.abs(original[offset + 2]! - replay[offset + 2]!);
    totalDifference += red + green + blue;
    if (red > changedThreshold || green > changedThreshold || blue > changedThreshold) {
      changed += 1;
    }
  }

  return {
    meanAbsDiff: totalDifference / original.length / 255,
    changedPixels: changed / (original.length / 3),
  };
}

export interface FidelityTolerance {
  /** Bound on the mean of the per-frame scores. */
  mean: number;
  /** Bound on the 95th percentile of the per-frame scores. */
  p95: number;
  /** Bound on the worst single frame. */
  max: number;
}

/**
 * Accepted drift for one run, in normalized mean absolute channel difference.
 *
 * A default record/replay pair of the same run measures 0 (the same frames and
 * timeline produce the same canvas frames), so these bounds are headroom for
 * codec and FFmpeg-build variation, not for a changed render. Re-exporting the
 * baseline run with a different pace fails the p95 and max bounds; see
 * docs/engineering/quality-and-validation.md for the measured control.
 */
export const REPLAY_FIDELITY_TOLERANCE: FidelityTolerance = {
  mean: 0.005,
  p95: 0.01,
  max: 0.02,
};

export interface FidelityReport {
  /** Frame pairs compared. */
  frames: number;
  mean: number;
  p95: number;
  max: number;
  /** Zero-based index of the worst frame. */
  worstFrame: number;
  /** Presentation time of the worst frame, from the output rate. */
  worstAtMs: number;
  tolerance: FidelityTolerance;
  withinTolerance: boolean;
  /** Human-readable reasons a tolerance was exceeded, empty when it passed. */
  failures: string[];
}

/** Nearest-rank percentile of an ascending list. */
function percentile(ascending: readonly number[], fraction: number): number {
  const rank = Math.max(1, Math.ceil(ascending.length * fraction));
  return ascending[Math.min(ascending.length - 1, rank - 1)]!;
}

const percent = (value: number): string => `${(value * 100).toFixed(3)}%`;

/**
 * Aggregate per-frame drift into the per-run report the fidelity check
 * prints and asserts on.
 */
export function summarizeFidelity(
  drifts: readonly FrameDrift[],
  options: { fps: number; tolerance?: FidelityTolerance },
): FidelityReport {
  if (drifts.length === 0) throw new Error('No frame pairs to summarize.');
  if (!(options.fps > 0)) throw new Error(`Output rate must be positive, got ${options.fps}.`);

  const scores = drifts.map((drift) => drift.meanAbsDiff);
  const ascending = [...scores].sort((a, b) => a - b);
  const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  const p95 = percentile(ascending, 0.95);
  const max = ascending[ascending.length - 1]!;
  const worstFrame = scores.indexOf(max);
  const tolerance = options.tolerance ?? REPLAY_FIDELITY_TOLERANCE;

  const failures: string[] = [];
  if (mean > tolerance.mean) {
    failures.push(`mean drift ${percent(mean)} exceeds ${percent(tolerance.mean)}`);
  }
  if (p95 > tolerance.p95) {
    failures.push(`p95 drift ${percent(p95)} exceeds ${percent(tolerance.p95)}`);
  }
  if (max > tolerance.max) {
    failures.push(`worst frame ${percent(max)} exceeds ${percent(tolerance.max)}`);
  }

  return {
    frames: drifts.length,
    mean,
    p95,
    max,
    worstFrame,
    worstAtMs: Math.round((worstFrame / options.fps) * 1_000),
    tolerance,
    withinTolerance: failures.length === 0,
    failures,
  };
}
