import { describe, expect, it } from 'vitest';
import {
  CAPTURE_VIEWPORT,
  DEFAULT_CAPTURE_DEVICE_SCALE_FACTOR,
  resolveCaptureGeometry,
} from './index.js';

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
