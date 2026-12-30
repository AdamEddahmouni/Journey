import { describe, expect, it } from 'vitest';
import { compareFrameVisuals } from './visual.js';
import type { RgbImage } from './types.js';

function solid(width: number, height: number, color: [number, number, number]): RgbImage {
  const data = new Uint8Array(width * height * 3);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 3] = color[0];
    data[index * 3 + 1] = color[1];
    data[index * 3 + 2] = color[2];
  }
  return { width, height, data };
}

function paintRect(
  image: RgbImage,
  rect: { x: number; y: number; width: number; height: number },
  color: [number, number, number],
): void {
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      const offset = (y * image.width + x) * 3;
      image.data[offset] = color[0];
      image.data[offset + 1] = color[1];
      image.data[offset + 2] = color[2];
    }
  }
}

describe('compareFrameVisuals', () => {
  it('returns no regions for identical frames', () => {
    const before = solid(32, 24, [10, 20, 30]);
    const after = solid(32, 24, [10, 20, 30]);
    const result = compareFrameVisuals(before, after);
    expect(result.changedPixelCount).toBe(0);
    expect(result.changedRatio).toBe(0);
    expect(result.regions).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.comparedPixels).toBe(32 * 24);
  });

  it('finds exact changed-region bounding boxes and keeps them separate', () => {
    const before = solid(96, 48, [0, 0, 0]);
    const after = solid(96, 48, [0, 0, 0]);
    paintRect(after, { x: 5, y: 6, width: 10, height: 8 }, [255, 255, 255]);
    paintRect(after, { x: 70, y: 30, width: 6, height: 5 }, [255, 0, 0]);
    const result = compareFrameVisuals(before, after, { cellSize: 8 });
    expect(result.changedPixelCount).toBe(10 * 8 + 6 * 5);
    expect(result.regions).toHaveLength(2);
    expect(result.regions[0]).toMatchObject({
      x: 5,
      y: 6,
      width: 10,
      height: 8,
      changedPixels: 80,
    });
    expect(result.regions[1]).toMatchObject({
      x: 70,
      y: 30,
      width: 6,
      height: 5,
      changedPixels: 30,
    });
    expect(result.regions[0]!.changedRatio).toBeCloseTo(80 / (96 * 48));
  });

  it('merges adjacent changed pixels into one connected region', () => {
    const before = solid(64, 32, [0, 0, 0]);
    const after = solid(64, 32, [0, 0, 0]);
    paintRect(after, { x: 4, y: 4, width: 20, height: 10 }, [255, 255, 255]);
    const result = compareFrameVisuals(before, after, { cellSize: 8 });
    expect(result.regions).toHaveLength(1);
    expect(result.regions[0]).toMatchObject({ x: 4, y: 4, width: 20, height: 10 });
  });

  it('excludes reviewed masks from counts and regions', () => {
    const before = solid(80, 40, [0, 0, 0]);
    const after = solid(80, 40, [0, 0, 0]);
    paintRect(after, { x: 4, y: 4, width: 10, height: 10 }, [255, 255, 255]);
    paintRect(after, { x: 50, y: 20, width: 10, height: 10 }, [255, 255, 255]);
    const result = compareFrameVisuals(before, after, {
      cellSize: 8,
      masks: [{ id: 'clock', reason: 'live clock', x: 0, y: 0, width: 20, height: 20 }],
    });
    expect(result.changedPixelCount).toBe(100);
    expect(result.regions).toHaveLength(1);
    expect(result.regions[0]).toMatchObject({ x: 50, y: 20, width: 10, height: 10 });
    expect(result.excludedPixels).toBe(400);
    expect(result.comparedPixels).toBe(80 * 40 - 400);
    expect(result.maskedAreaRatio).toBeCloseTo(400 / (80 * 40));
  });

  it('refuses masks above the reviewed area cap', () => {
    const before = solid(80, 40, [0, 0, 0]);
    const after = solid(80, 40, [0, 0, 0]);
    expect(() =>
      compareFrameVisuals(before, after, {
        masks: [{ id: 'huge', reason: 'too much', x: 0, y: 0, width: 80, height: 40 }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'mask.area-exceeded' }));
  });

  it('caps returned regions and reports truncation', () => {
    const before = solid(160, 160, [0, 0, 0]);
    const after = solid(160, 160, [0, 0, 0]);
    for (let index = 0; index < 6; index += 1) {
      paintRect(after, { x: index * 24 + 2, y: 10, width: 8, height: 8 }, [255, 255, 255]);
    }
    const result = compareFrameVisuals(before, after, { cellSize: 4, maxRegions: 2 });
    expect(result.regions).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.changedPixelCount).toBe(6 * 64);
  });

  it('respects the per-channel threshold and rejects invalid inputs', () => {
    const before = solid(16, 16, [100, 100, 100]);
    const after = solid(16, 16, [110, 100, 100]);
    expect(
      compareFrameVisuals(before, after, { changedPixelThreshold: 16 }).changedPixelCount,
    ).toBe(0);
    expect(compareFrameVisuals(before, after, { changedPixelThreshold: 8 }).changedPixelCount).toBe(
      256,
    );
    expect(() =>
      compareFrameVisuals(solid(16, 16, [0, 0, 0]), solid(8, 16, [0, 0, 0])),
    ).toThrowError(expect.objectContaining({ code: 'visual.size-mismatch' }));
    expect(() =>
      compareFrameVisuals({ width: 2, height: 2, data: new Uint8Array(1) }, solid(2, 2, [0, 0, 0])),
    ).toThrowError(expect.objectContaining({ code: 'visual.invalid-frame' }));
  });
});
