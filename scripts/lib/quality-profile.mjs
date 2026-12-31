/**
 * Motion profile shared by the objective quality scripts. Recording and export
 * use the project's presentation motion and cursor pacing, so the scripts read
 * the same fields instead of protocol defaults.
 */
export function qualityMotionProfile(motionProfileForMode, presentation) {
  return motionProfileForMode('normal', presentation?.motion ?? 'smooth', presentation?.pacing);
}
