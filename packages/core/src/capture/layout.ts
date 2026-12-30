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

export type StageOrientation = 'landscape' | 'portrait' | 'square';

export interface StageLayout {
  stage: StageSize;
  /** The page area fitted to the captured viewport, in stage coordinates. */
  page: Box;
  /** Uniform design scale relative to the reference stage. */
  scale: number;
  /** Shape of the output stage, used for safe-area-aware overlay placement. */
  orientation: StageOrientation;
  /** 90% action-safe rectangle: platform UI can cover the outer 5% per side. */
  safeArea: Box;
  /** 80% title-safe rectangle: keep text and captions inside this area. */
  titleSafeArea: Box;
  cornerRadius: number;
  /** Text baseline for project captions and the watermark; safe-area aware. */
  captionY: number;
  /** Horizontal start/end bounds for project captions and the watermark. */
  captionLeft: number;
  captionRight: number;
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
  const orientation: StageOrientation =
    stage.width > stage.height ? 'landscape' : stage.width < stage.height ? 'portrait' : 'square';
  // Landscape keeps the original 1920x1080 reference. Portrait and square
  // reference their 1080px short side so overlay type stays readable instead
  // of shrinking to 56% because the stage is tall.
  const scale =
    orientation === 'landscape'
      ? Math.min(stage.width / REFERENCE_STAGE.width, stage.height / REFERENCE_STAGE.height)
      : stage.width / REFERENCE_STAGE.height;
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

  const safeInset = { x: Math.round(stage.width * 0.05), y: Math.round(stage.height * 0.05) };
  const titleInset = { x: Math.round(stage.width * 0.1), y: Math.round(stage.height * 0.1) };
  const safeArea: Box = {
    x: safeInset.x,
    y: safeInset.y,
    width: stage.width - safeInset.x * 2,
    height: stage.height - safeInset.y * 2,
  };
  const titleSafeArea: Box = {
    x: titleInset.x,
    y: titleInset.y,
    width: stage.width - titleInset.x * 2,
    height: stage.height - titleInset.y * 2,
  };

  const page: Box = {
    x: Math.round((stage.width - pageWidth) / 2),
    y: Math.round((stage.height - pageHeight) / 2),
    width: Math.round(pageWidth),
    height: Math.round(pageHeight),
  };
  // Landscape keeps its original footer position for backward compatibility.
  // Vertical stages keep the project caption and watermark inside the 80%
  // title-safe rectangle instead of the legacy bottom edge.
  const captionY =
    orientation === 'landscape'
      ? Math.round(stage.height - 18 * scale)
      : Math.round(titleSafeArea.y + titleSafeArea.height - 18 * scale);
  return {
    stage,
    page,
    scale,
    orientation,
    safeArea,
    titleSafeArea,
    cornerRadius:
      options.radius === undefined
        ? Math.max(2, Math.round(16 * scale))
        : Math.max(0, Math.round(options.radius * scale)),
    captionY,
    captionLeft: orientation === 'landscape' ? page.x : titleSafeArea.x,
    captionRight:
      orientation === 'landscape' ? page.x + page.width : titleSafeArea.x + titleSafeArea.width,
    captionFontPx: Math.max(8, Math.round((orientation === 'landscape' ? 16 : 18) * scale)),
  };
}
