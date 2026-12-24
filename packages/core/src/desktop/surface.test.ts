import { describe, expect, it } from 'vitest';
import {
  frameGeometryOf,
  framePointToScreen,
  frameRectangleToScreen,
  windowOverlapsFrame,
  type DesktopWindow,
  type ScreenRectangle,
} from './surface.js';

describe('frameGeometryOf', () => {
  it('derives the scale from the captured region', () => {
    const geometry = frameGeometryOf(
      { x: -1920, y: -120, width: 3840, height: 2160 },
      { width: 1920, height: 1080 },
    );
    expect(geometry).toEqual({
      bounds: { x: -1920, y: -120, width: 3840, height: 2160 },
      frame: { width: 1920, height: 1080 },
      scale: 2,
    });
  });

  it('rejects an empty frame', () => {
    expect(() =>
      frameGeometryOf({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 10 }),
    ).toThrow('positive size');
  });

  it('rejects empty bounds', () => {
    expect(() =>
      frameGeometryOf({ x: 0, y: 0, width: 0, height: 10 }, { width: 10, height: 10 }),
    ).toThrow('positive');
  });
});

describe('framePointToScreen', () => {
  const unscaled = frameGeometryOf(
    { x: 0, y: 0, width: 1920, height: 1080 },
    { width: 1920, height: 1080 },
  );

  it('is the identity for an unscaled frame at the origin', () => {
    expect(framePointToScreen({ x: 640, y: 360 }, unscaled)).toEqual({ x: 640, y: 360 });
  });

  it('maps a downscaled frame back to physical pixels', () => {
    const half = frameGeometryOf(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { width: 960, height: 540 },
    );
    expect(framePointToScreen({ x: 100, y: 50 }, half)).toEqual({ x: 200, y: 100 });
  });

  it('folds the DPI scale into the same factor', () => {
    // A 150% display captured at its physical size still maps one to one.
    const physical = frameGeometryOf(
      { x: 0, y: 0, width: 2560, height: 1440 },
      { width: 2560, height: 1440 },
    );
    expect(framePointToScreen({ x: 10, y: 10 }, physical)).toEqual({ x: 10, y: 10 });
    // The same display captured into a downscaled frame is a single factor.
    const downscaled = frameGeometryOf(
      { x: 0, y: 0, width: 2560, height: 1440 },
      { width: 1280, height: 720 },
    );
    expect(framePointToScreen({ x: 10, y: 10 }, downscaled)).toEqual({ x: 20, y: 20 });
  });

  it('maps a frame on a monitor left of and above the primary one', () => {
    const left = frameGeometryOf(
      { x: -1920, y: -120, width: 1920, height: 1080 },
      { width: 1920, height: 1080 },
    );
    expect(framePointToScreen({ x: 0, y: 0 }, left)).toEqual({ x: -1920, y: -120 });
    expect(framePointToScreen({ x: 100, y: 50 }, left)).toEqual({ x: -1820, y: -70 });
  });

  it('does not round intermediate coordinates', () => {
    const odd = frameGeometryOf({ x: 0, y: 0, width: 5, height: 5 }, { width: 2, height: 2 });
    expect(framePointToScreen({ x: 1, y: 1 }, odd)).toEqual({ x: 2.5, y: 2.5 });
  });
});

describe('frameRectangleToScreen', () => {
  it('maps origin and size with the same transform', () => {
    const geometry = frameGeometryOf(
      { x: -100, y: 200, width: 2000, height: 1000 },
      { width: 1000, height: 500 },
    );
    expect(frameRectangleToScreen({ x: 10, y: 20, width: 30, height: 40 }, geometry)).toEqual({
      x: -80,
      y: 240,
      width: 60,
      height: 80,
    });
  });
});

describe('windowOverlapsFrame', () => {
  const geometry = frameGeometryOf(
    { x: 0, y: 0, width: 200, height: 100 },
    { width: 200, height: 100 },
  );
  const window = (bounds?: ScreenRectangle): DesktopWindow => ({
    app: 'notepad.exe',
    title: 'Notepad',
    ...(bounds === undefined ? {} : { bounds }),
  });

  it('treats a window with no reported bounds as covered', () => {
    expect(windowOverlapsFrame(window(), geometry)).toBe(true);
  });

  it('accepts a window that overlaps, including a maximized one past the frame', () => {
    expect(windowOverlapsFrame(window({ x: 10, y: 10, width: 50, height: 50 }), geometry)).toBe(
      true,
    );
    expect(windowOverlapsFrame(window({ x: -8, y: -8, width: 216, height: 116 }), geometry)).toBe(
      true,
    );
  });

  it('refuses a window on another monitor or exactly on the frame edge', () => {
    expect(
      windowOverlapsFrame(window({ x: -1920, y: 0, width: 1920, height: 1080 }), geometry),
    ).toBe(false);
    expect(windowOverlapsFrame(window({ x: 200, y: 0, width: 50, height: 50 }), geometry)).toBe(
      false,
    );
  });
});
