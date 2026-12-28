import { describe, expect, it } from 'vitest';
import {
  CAPTURE_FORMATS,
  CAPTURE_VIEWPORT,
  DEFAULT_CAPTURE_DEVICE_SCALE_FACTOR,
  aspectsMatch,
  assertNativeCaptureForStage,
  captureFormatForPresentation,
  resolveCaptureGeometry,
} from './index.js';
import { stageLayout } from '../capture/layout.js';

describe('capture geometry', () => {
  it('keeps the qualified 1920x1080 Chromium default', () => {
    expect(resolveCaptureGeometry()).toEqual({
      viewport: CAPTURE_VIEWPORT,
      deviceScaleFactor: DEFAULT_CAPTURE_DEVICE_SCALE_FACTOR,
    });
  });

  it('accepts a portrait mobile viewport with a custom device scale', () => {
    expect(
      resolveCaptureGeometry({ viewport: { width: 450, height: 800 }, deviceScaleFactor: 2 }),
    ).toEqual({ viewport: { width: 450, height: 800 }, deviceScaleFactor: 2 });
  });

  it('exposes native capture presets for 9:16, 1:1 and 4:5', () => {
    expect(resolveCaptureGeometry(CAPTURE_FORMATS['9:16'])).toEqual({
      viewport: { width: 450, height: 800 },
      deviceScaleFactor: 2,
    });
    expect(resolveCaptureGeometry(CAPTURE_FORMATS['1:1'])).toEqual({
      viewport: { width: 800, height: 800 },
      deviceScaleFactor: 2,
    });
    expect(resolveCaptureGeometry(CAPTURE_FORMATS['4:5'])).toEqual({
      viewport: { width: 720, height: 900 },
      deviceScaleFactor: 2,
    });
    expect(captureFormatForPresentation({ width: 1_080, height: 1_920 })?.id).toBe('9:16');
    expect(captureFormatForPresentation({ width: 1_080, height: 1_080 })?.id).toBe('1:1');
    expect(captureFormatForPresentation({ width: 1_080, height: 1_350 })?.id).toBe('4:5');
    expect(captureFormatForPresentation({ width: 1_280, height: 720 })?.id).toBe('16:9');
  });

  it('fills a matching stage instead of letterboxing a landscape capture', () => {
    const landscape = stageLayout({ width: 1_080, height: 1_920 }, CAPTURE_VIEWPORT);
    const portrait = stageLayout(
      CAPTURE_FORMATS['9:16'].presentation,
      CAPTURE_FORMATS['9:16'].viewport,
    );
    const square = stageLayout(
      CAPTURE_FORMATS['1:1'].presentation,
      CAPTURE_FORMATS['1:1'].viewport,
    );
    const fourFive = stageLayout(
      CAPTURE_FORMATS['4:5'].presentation,
      CAPTURE_FORMATS['4:5'].viewport,
    );
    // A 16:9 capture on a 9:16 stage stays a short landscape strip.
    expect(landscape.page.height).toBeLessThan(landscape.stage.height * 0.5);
    expect(portrait.page.height).toBeGreaterThan(portrait.stage.height * 0.8);
    expect(square.page.width).toBe(square.page.height);
    expect(fourFive.page.width / fourFive.page.height).toBeCloseTo(4 / 5, 2);
    expect(
      aspectsMatch(CAPTURE_FORMATS['9:16'].viewport, CAPTURE_FORMATS['9:16'].presentation),
    ).toBe(true);
  });

  it('rejects letterboxing a landscape capture into a portrait stage', () => {
    expect(() =>
      assertNativeCaptureForStage(CAPTURE_VIEWPORT, { width: 1_080, height: 1_920 }),
    ).toThrow(/native 9:16 recording is required/);
    expect(() =>
      assertNativeCaptureForStage(
        CAPTURE_FORMATS['9:16'].viewport,
        CAPTURE_FORMATS['9:16'].presentation,
      ),
    ).not.toThrow();
  });

  it('rejects viewport sizes outside the supported bounds', () => {
    for (const viewport of [
      { width: 100, height: 800 },
      { width: 450, height: 200 },
      { width: 4_000, height: 800 },
      { width: 450.5, height: 800 },
      { width: Number.NaN, height: 800 },
    ]) {
      expect(() => resolveCaptureGeometry({ viewport })).toThrow(/Unsupported capture viewport/);
    }
  });

  it('rejects a device scale factor outside 1-4', () => {
    for (const deviceScaleFactor of [0, 0.5, 4.5, Number.NaN]) {
      expect(() => resolveCaptureGeometry({ deviceScaleFactor })).toThrow(
        /Unsupported capture device scale factor/,
      );
    }
  });
});
