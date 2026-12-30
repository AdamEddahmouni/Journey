import { describe, expect, it } from 'vitest';
import { assertSupportedStage, stageLayout } from './layout.js';

const viewport = { width: 1_920, height: 1_080 };

describe('stage layout', () => {
  it('keeps the reference 1920x1080 composition exactly', () => {
    const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
    expect(layout.page).toEqual({ x: 64, y: 36, width: 1_792, height: 1_008 });
    expect(layout.scale).toBe(1);
    expect(layout.captionY).toBe(1_062);
  });

  it('scales uniformly for a 1280x720 stage', () => {
    const layout = stageLayout({ width: 1_280, height: 720 }, viewport);
    expect(layout.scale).toBeCloseTo(2 / 3, 6);
    // Same 16:9 page, proportional margins, no stretch.
    expect(layout.page.width / layout.page.height).toBeCloseTo(16 / 9, 2);
    expect(layout.page.x).toBeGreaterThan(40);
    expect(layout.page.y).toBeGreaterThan(20);
    expect(layout.captionY).toBe(708);
  });

  it('pillarboxes the page when the stage is taller than the viewport', () => {
    const layout = stageLayout({ width: 1_920, height: 1_200 }, viewport);
    expect(layout.page.width).toBe(1_792);
    expect(layout.page.height).toBe(1_008);
    expect(layout.page.x).toBe(64);
    // Centered vertically instead of stretched to the stage.
    expect(layout.page.y).toBe(96);
  });

  it('preserves the viewport aspect ratio for a square stage', () => {
    const layout = stageLayout({ width: 1_000, height: 1_000 }, viewport);
    expect(layout.page.width / layout.page.height).toBeCloseTo(16 / 9, 2);
    expect(layout.page.x + layout.page.width).toBeLessThanOrEqual(1_000);
    expect(layout.page.y + layout.page.height).toBeLessThanOrEqual(1_000);
  });

  it('fits a non-16:9 viewport inside the page area', () => {
    const layout = stageLayout({ width: 1_920, height: 1_080 }, { width: 1_080, height: 1_080 });
    expect(layout.page.width).toBe(layout.page.height);
    expect(layout.page.height).toBeLessThanOrEqual(1_008);
    expect(layout.page.x).toBeGreaterThan(64);
  });

  it('is monotonic in stage size', () => {
    const small = stageLayout({ width: 1_280, height: 720 }, viewport);
    const large = stageLayout({ width: 2_560, height: 1_440 }, viewport);
    expect(large.scale).toBeGreaterThan(small.scale);
    expect(large.page.width).toBeGreaterThan(small.page.width);
  });

  it('uses a readable vertical scale, native page aspect and safe areas in portrait', () => {
    const portraitViewport = { width: 1_080, height: 1_920 };
    const layout = stageLayout(portraitViewport, portraitViewport);
    expect(layout.orientation).toBe('portrait');
    expect(layout.scale).toBe(1);
    expect(layout.page.width / layout.page.height).toBeCloseTo(9 / 16, 3);
    expect(layout.page.width).toBeGreaterThan(900);
    expect(layout.page.height).toBeGreaterThan(1_600);
    expect(layout.safeArea).toEqual({ x: 54, y: 96, width: 972, height: 1_728 });
    expect(layout.titleSafeArea).toEqual({ x: 108, y: 192, width: 864, height: 1_536 });
    expect(layout.captionFontPx).toBe(18);
    expect(layout.captionY).toBe(1_710);
    expect(layout.captionLeft).toBe(layout.titleSafeArea.x);
    expect(layout.captionRight).toBe(layout.titleSafeArea.x + layout.titleSafeArea.width);
    expect(layout.captionY - layout.captionFontPx / 2).toBeGreaterThanOrEqual(
      layout.titleSafeArea.y,
    );
    expect(layout.captionY + layout.captionFontPx / 2).toBeLessThanOrEqual(
      layout.titleSafeArea.y + layout.titleSafeArea.height,
    );
  });

  it('uses the vertical scale and native square page for a square stage', () => {
    const squareViewport = { width: 1_080, height: 1_080 };
    const layout = stageLayout(squareViewport, squareViewport);
    expect(layout.orientation).toBe('square');
    expect(layout.scale).toBe(1);
    expect(layout.page).toEqual({ x: 64, y: 64, width: 952, height: 952 });
    expect(layout.safeArea).toEqual({ x: 54, y: 54, width: 972, height: 972 });
    expect(layout.titleSafeArea).toEqual({ x: 108, y: 108, width: 864, height: 864 });
    expect(layout.captionFontPx).toBe(18);
    expect(layout.captionY).toBe(954);
    expect(layout.captionLeft).toBe(layout.titleSafeArea.x);
    expect(layout.captionRight).toBe(layout.titleSafeArea.x + layout.titleSafeArea.width);
    expect(layout.captionY - layout.captionFontPx / 2).toBeGreaterThanOrEqual(
      layout.titleSafeArea.y,
    );
    expect(layout.captionY + layout.captionFontPx / 2).toBeLessThanOrEqual(
      layout.titleSafeArea.y + layout.titleSafeArea.height,
    );
  });
});

describe('supported stage sizes', () => {
  it('accepts standard and alternative landscape resolutions', () => {
    for (const stage of [
      { width: 1_920, height: 1_080 },
      { width: 1_280, height: 720 },
      { width: 2_560, height: 1_440 },
      { width: 3_840, height: 2_160 },
      { width: 1_920, height: 1_200 },
    ]) {
      expect(() => assertSupportedStage(stage)).not.toThrow();
    }
  });

  it('rejects odd dimensions instead of silently rounding them', () => {
    expect(() => assertSupportedStage({ width: 1_921, height: 1_080 })).toThrow(/even/);
  });

  it('rejects sizes outside the compositor limits', () => {
    expect(() => assertSupportedStage({ width: 300, height: 240 })).toThrow(/minimum/);
    expect(() => assertSupportedStage({ width: 7_680, height: 4_320 })).toThrow(/maximum/);
  });

  it('rejects fractional dimensions', () => {
    expect(() => assertSupportedStage({ width: 1_280.5, height: 720 })).toThrow(/whole/);
  });
});
