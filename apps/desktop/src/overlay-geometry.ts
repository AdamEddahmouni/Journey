export const OVERLAY_WIDTH = 420;
export const OVERLAY_HEIGHT = 360;
export const WINDOW_MARGIN = 24;

export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The overlay sits in the bottom-right corner of the primary display's work area. */
export function overlayBounds(workArea: WorkArea): OverlayBounds {
  return {
    x: workArea.x + workArea.width - OVERLAY_WIDTH - WINDOW_MARGIN,
    y: workArea.y + workArea.height - OVERLAY_HEIGHT - WINDOW_MARGIN,
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
  };
}
