/**
 * Visual comparison helpers for reviewed drift inspection.
 *
 * The semantic/pixel comparison in `compare.ts` decides pass/cosmetic/target
 * loss. These helpers turn a before/after frame pair into reviewable visual
 * evidence: changed regions with exact bounding boxes, after reviewed masks
 * are excluded. They are pure and bounded: no files are read or written and
 * the number of returned regions is capped.
 */

import type { DriftMask, RgbImage } from './types.js';
import { DriftError, MAX_FRAME_EDGE } from './types.js';
import { validateMasks } from './compare.js';

export interface VisualRegion {
  /** Pixel bounding box, inclusive start and exclusive end. */
  x: number;
  y: number;
  width: number;
  height: number;
  changedPixels: number;
  /** Share of the compared (unmasked) frame pixels inside this region. */
  changedRatio: number;
}

export interface VisualComparison {
  width: number;
  height: number;
  totalPixels: number;
  comparedPixels: number;
  excludedPixels: number;
  changedPixelCount: number;
  /** Changed pixels / compared pixels, 0 when nothing was compared. */
  changedRatio: number;
  regions: VisualRegion[];
  /** True when more connected changed regions exist than `maxRegions`. */
  truncated: boolean;
  maskedAreaRatio: number;
}

export interface VisualComparisonOptions {
  /** Reviewed masks to exclude from pixel comparison. */
  masks?: readonly DriftMask[] | undefined;
  /** Per-channel difference above which a pixel counts as changed (0..255). */
  changedPixelThreshold?: number | undefined;
  /** Coarse cell edge used to group changed pixels into regions. */
  cellSize?: number | undefined;
  /** Changed pixels a cell needs before it joins a region. */
  minRegionPixels?: number | undefined;
  /** Maximum number of regions returned (top by changed pixels). */
  maxRegions?: number | undefined;
  /** Maximum share of the frame the reviewed masks may hide. */
  maxMaskedAreaRatio?: number | undefined;
}

const DEFAULT_CELL_SIZE = 16;
const DEFAULT_MAX_REGIONS = 24;

function assertFinitePositiveInt(value: number, name: string, max?: number): void {
  if (!Number.isInteger(value) || value <= 0 || (max !== undefined && value > max)) {
    throw new DriftError(
      'visual.invalid-option',
      `${name} must be a positive integer${max === undefined ? '' : ` up to ${max}`}.`,
    );
  }
}

function validateImage(image: RgbImage, label: string): void {
  assertFinitePositiveInt(image.width, `${label} width`, MAX_FRAME_EDGE);
  assertFinitePositiveInt(image.height, `${label} height`, MAX_FRAME_EDGE);
  if (image.data.length !== image.width * image.height * 3) {
    throw new DriftError(
      'visual.invalid-frame',
      `${label} pixel data is not tightly packed RGB for ${image.width}x${image.height}.`,
    );
  }
}

/**
 * Find connected changed regions between two equally sized RGB frames.
 *
 * Changed pixels are grouped on a coarse grid; each returned box is the exact
 * bounding box of the changed pixels in its connected component. Reviewed
 * masks are validated with the same area cap as drift comparison and excluded
 * from both counts and regions.
 */
export function compareFrameVisuals(
  before: RgbImage,
  after: RgbImage,
  options: VisualComparisonOptions = {},
): VisualComparison {
  validateImage(before, 'Before frame');
  validateImage(after, 'After frame');
  if (before.width !== after.width || before.height !== after.height) {
    throw new DriftError(
      'visual.size-mismatch',
      `Frames differ in size (${before.width}x${before.height} vs ${after.width}x${after.height}).`,
    );
  }
  const width = before.width;
  const height = before.height;
  const threshold = options.changedPixelThreshold ?? 16;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new DriftError(
      'visual.invalid-option',
      'changedPixelThreshold must be between 0 and 255.',
    );
  }
  const cellSize = options.cellSize ?? DEFAULT_CELL_SIZE;
  assertFinitePositiveInt(cellSize, 'cellSize', Math.max(width, height));
  const minRegionPixels = options.minRegionPixels ?? 1;
  assertFinitePositiveInt(minRegionPixels, 'minRegionPixels', width * height);
  const maxRegions = options.maxRegions ?? DEFAULT_MAX_REGIONS;
  assertFinitePositiveInt(maxRegions, 'maxRegions');

  const validated = validateMasks(
    options.masks ?? [],
    { width, height },
    options.maxMaskedAreaRatio === undefined
      ? {}
      : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
  );
  const masked = new Uint8Array(width * height);
  for (const mask of validated.masks) {
    for (let row = mask.y; row < mask.y + mask.height; row += 1) {
      masked.fill(1, row * width + mask.x, row * width + mask.x + mask.width);
    }
  }

  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const cellCount = cols * rows;
  const counts = new Int32Array(cellCount);
  const minXGrid = new Int32Array(cellCount).fill(width);
  const minYGrid = new Int32Array(cellCount).fill(height);
  const maxXGrid = new Int32Array(cellCount).fill(-1);
  const maxYGrid = new Int32Array(cellCount).fill(-1);

  let comparedPixels = 0;
  let changedPixelCount = 0;
  const beforeData = before.data;
  const afterData = after.data;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * width;
    const cellRow = Math.floor(y / cellSize);
    for (let x = 0; x < width; x += 1) {
      const pixel = rowStart + x;
      if (masked[pixel] === 1) continue;
      comparedPixels += 1;
      const offset = pixel * 3;
      const dr = Math.abs(beforeData[offset]! - afterData[offset]!);
      const dg = Math.abs(beforeData[offset + 1]! - afterData[offset + 1]!);
      const db = Math.abs(beforeData[offset + 2]! - afterData[offset + 2]!);
      if (dr <= threshold && dg <= threshold && db <= threshold) continue;
      changedPixelCount += 1;
      const cell = cellRow * cols + Math.floor(x / cellSize);
      counts[cell] = counts[cell]! + 1;
      if (x < minXGrid[cell]!) minXGrid[cell] = x;
      if (y < minYGrid[cell]!) minYGrid[cell] = y;
      if (x > maxXGrid[cell]!) maxXGrid[cell] = x;
      if (y > maxYGrid[cell]!) maxYGrid[cell] = y;
    }
  }

  const occupied = new Uint8Array(cellCount);
  for (let cell = 0; cell < cellCount; cell += 1) {
    if (counts[cell]! >= minRegionPixels) occupied[cell] = 1;
  }
  const visited = new Uint8Array(cellCount);
  const components: VisualRegion[] = [];
  const stack: number[] = [];
  for (let start = 0; start < cellCount; start += 1) {
    if (occupied[start] !== 1 || visited[start] === 1) continue;
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let pixels = 0;
    while (stack.length > 0) {
      const cell = stack.pop()!;
      const cx = cell % cols;
      const cy = Math.floor(cell / cols);
      if (minXGrid[cell]! < minX) minX = minXGrid[cell]!;
      if (minYGrid[cell]! < minY) minY = minYGrid[cell]!;
      if (maxXGrid[cell]! > maxX) maxX = maxXGrid[cell]!;
      if (maxYGrid[cell]! > maxY) maxY = maxYGrid[cell]!;
      pixels += counts[cell]!;
      const neighbors = [
        cx > 0 ? cell - 1 : -1,
        cx + 1 < cols ? cell + 1 : -1,
        cy > 0 ? cell - cols : -1,
        cy + 1 < rows ? cell + cols : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor < 0 || occupied[neighbor] !== 1 || visited[neighbor] === 1) continue;
        visited[neighbor] = 1;
        stack.push(neighbor);
      }
    }
    components.push({
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
      changedPixels: pixels,
      changedRatio: comparedPixels === 0 ? 0 : pixels / comparedPixels,
    });
  }

  components.sort(
    (a, b) => b.changedPixels - a.changedPixels || a.y - b.y || a.x - b.x || a.width - b.width,
  );
  const regions = components.slice(0, maxRegions);
  const totalPixels = width * height;
  return {
    width,
    height,
    totalPixels,
    comparedPixels,
    excludedPixels: totalPixels - comparedPixels,
    changedPixelCount,
    changedRatio: comparedPixels === 0 ? 0 : changedPixelCount / comparedPixels,
    regions,
    truncated: components.length > maxRegions,
    maskedAreaRatio: validated.maskedAreaRatio,
  };
}
