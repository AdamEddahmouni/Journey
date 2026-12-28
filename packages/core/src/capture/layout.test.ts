import { describe, expect, it } from 'vitest';
import { assertSupportedStage, stageLayout } from './layout.js';

const viewport = { width: 1_920, height: 1_080 };

describe('stage layout', () => {
  it('keeps the reference 1920x1080 composition exactly', () => {
    const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
    expect(layout.page).toEqual({ x: 64, y: 36, width: 1_792, height: 1_008 });
    expect(layout.scale).toBe(1);
    expect(layout.overlayScale).toBe(1);
    expect(layout.captionFontPx).toBe(16);
    expect(layout.captionY).toBe(1_062);
  });

  it('keeps native portrait and square stages readable for chrome overlays', () => {
    const portrait = stageLayout({ width: 1_080, height: 1_920 }, { width: 450, height: 800 });
    expect(portrait.scale).toBeCloseTo(0.5625, 4);
    expect(portrait.overlayScale).toBe(1);
    expect(portrait.captionFontPx).toBe(16);
    const square = stageLayout({ width: 1_080, height: 1_080 }, { width: 800, height: 800 });
    expect(square.overlayScale).toBe(1);
    expect(square.captionFontPx).toBe(16);
  });

  it('scales uniformly for a 1280x720 stage', () => {
    const layout = stageLayout({ width: 1_280, height: 720 }, viewport);
    expect(layout.scale).toBeCloseTo(2 / 3, 6);
    expect(layout.overlayScale).toBeCloseTo(2 / 3, 6);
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
