/**
 * Stage layout - the output canvas and the page area inside it.
 *
 * Two dimensions must not be confused: the browser viewport (what was
 * captured) and the presentation stage (what is encoded). The stage is
 * configurable; the layout fits the captured viewport's aspect ratio inside
 * it, so changing the output resolution scales the composition instead of
 * stretching the application or changing its responsive layout.
 *
 * Every size is expressed relative to one reference design (1920x1080) and
 * scaled uniformly, so a 1280x720 export is the same picture at 2/3 size.
 */

import type { Box, ViewportSize } from '../timeline.js';

export interface StageSize {
  width: number;
  height: number;
}

export interface StageLayout {
  stage: StageSize;
  /** The 16:9-style page area, in stage coordinates. */
  page: Box;
  /** Uniform design scale relative to the reference stage. */
  scale: number;
  /**
   * Scale for cursor, captions and chrome on native non-landscape stages. Matches
   * {@link scale} on the reference 1920x1080 stage so landscape exports stay unchanged.
   */
  overlayScale: number;
  cornerRadius: number;
  captionY: number;
  captionFontPx: number;
}

/** The design every layout is derived from; 1920x1080 is the product default. */
export const REFERENCE_STAGE: StageSize = { width: 1_920, height: 1_080 };
const REFERENCE_MARGIN = { x: 64, y: 36 } as const;

/**
 * Largest stage the compositor accepts. The protocol allows more, but one
 * frame is width * height * 4 bytes of RGBA streamed at the output rate; 4K
 * UHD is the documented capability and anything above is rejected, not
 * silently shrunk.
 */
export const MAX_STAGE: StageSize = { width: 3_840, height: 2_160 };
export const MIN_STAGE: StageSize = { width: 320, height: 240 };

const NARROW_STAGE_REFERENCE_WIDTH = 1_080;
const ASPECT_TOLERANCE = 0.02;

function aspectsMatch(
  left: ViewportSize,
  right: ViewportSize,
  tolerance = ASPECT_TOLERANCE,
): boolean {
  const a = left.width / left.height;
  const b = right.width / right.height;
  if (!(a > 0) || !(b > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) / Math.max(a, b) <= tolerance;
}

/**
 * Readable overlay scale for native portrait, square and 4:5 stages. The minimum
 * of width/height against the 1920x1080 reference shrinks captions and cursors
 * on 1080px-wide stages; keep those overlays at the narrow-stage reference width.
 */
export function overlayDesignScale(
  stage: StageSize,
  layout: Pick<StageLayout, 'scale'>,
  viewport: ViewportSize,
): number {
  if (stage.width === REFERENCE_STAGE.width && stage.height === REFERENCE_STAGE.height) {
    return layout.scale;
  }
  // Native matching-aspect captures (viewport fits the stage width) keep readable
  // chrome; downscaled 16:9 exports (viewport wider than the stage) stay proportional.
  if (aspectsMatch(stage, viewport) && viewport.width <= stage.width) {
    return Math.max(layout.scale, stage.width / NARROW_STAGE_REFERENCE_WIDTH);
  }
  return layout.scale;
}

/**
 * Validate an output stage. H.264 in a yuv420p MP4 needs even dimensions, so
 * an odd value is rejected rather than quietly rounded (which would make the
 * media disagree with the requested presentation).
 */
export function assertSupportedStage(stage: StageSize): void {
  const { width, height } = stage;
  const problem =
    !Number.isInteger(width) || !Number.isInteger(height)
      ? 'width and height must be whole numbers'
      : width % 2 !== 0 || height % 2 !== 0
        ? 'width and height must be even for H.264 (yuv420p) output'
        : width < MIN_STAGE.width || height < MIN_STAGE.height
          ? `the minimum is ${MIN_STAGE.width}x${MIN_STAGE.height}`
          : width > MAX_STAGE.width || height > MAX_STAGE.height
            ? `the maximum is ${MAX_STAGE.width}x${MAX_STAGE.height}`
            : null;
  if (problem) throw new Error(`Unsupported presentation size ${width}x${height}: ${problem}.`);
}

/**
 * The page area, margins and caption for a stage showing `viewport`.
 * `radius` overrides the window corner radius, in design pixels; 0 is a
 * square window, and omitting it keeps the default.
 */
export function stageLayout(
  stage: StageSize,
  viewport: ViewportSize,
  options: { radius?: number | undefined } = {},
): StageLayout {
  const scale = Math.min(
    stage.width / REFERENCE_STAGE.width,
    stage.height / REFERENCE_STAGE.height,
  );
  const marginX = Math.round(REFERENCE_MARGIN.x * scale);
  const marginY = Math.round(REFERENCE_MARGIN.y * scale);
  const innerWidth = Math.max(1, stage.width - marginX * 2);
  const innerHeight = Math.max(1, stage.height - marginY * 2);

  // Fit the captured viewport's aspect ratio inside the margins: letterbox
  // rather than stretch when the stage is not the viewport's shape.
  const aspect = viewport.width / viewport.height;
  let pageWidth = innerWidth;
  let pageHeight = pageWidth / aspect;
  if (pageHeight > innerHeight) {
    pageHeight = innerHeight;
    pageWidth = pageHeight * aspect;
  }

  const overlayScale = overlayDesignScale(stage, { scale }, viewport);
  return {
    stage,
    page: {
      x: Math.round((stage.width - pageWidth) / 2),
      y: Math.round((stage.height - pageHeight) / 2),
      width: Math.round(pageWidth),
      height: Math.round(pageHeight),
    },
    scale,
    overlayScale,
    cornerRadius:
      options.radius === undefined
        ? Math.max(2, Math.round(16 * scale))
        : Math.max(0, Math.round(options.radius * scale)),
    captionY: Math.round(stage.height - 18 * overlayScale),
    captionFontPx: Math.max(8, Math.round(16 * overlayScale)),
  };
}
