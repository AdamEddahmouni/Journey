import { describe, expect, it } from 'vitest';
import { OVERLAY_HEIGHT, OVERLAY_WIDTH, WINDOW_MARGIN, overlayBounds } from './overlay-geometry.js';

describe('overlayBounds', () => {
  it('places the overlay in the bottom-right corner of the work area', () => {
    expect(overlayBounds({ x: 0, y: 0, width: 1440, height: 900 })).toEqual({
      x: 1440 - OVERLAY_WIDTH - WINDOW_MARGIN,
      y: 900 - OVERLAY_HEIGHT - WINDOW_MARGIN,
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
    });
  });

  it('follows an offset work area, such as one above a taskbar', () => {
    expect(overlayBounds({ x: 20, y: 10, width: 1280, height: 680 })).toEqual({
      x: 20 + 1280 - OVERLAY_WIDTH - WINDOW_MARGIN,
      y: 10 + 680 - OVERLAY_HEIGHT - WINDOW_MARGIN,
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
    });
  });
});
