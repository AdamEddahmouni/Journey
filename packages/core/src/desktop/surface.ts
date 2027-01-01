import type { DesktopAction } from '@journey/protocol';

/** A rectangle in physical desktop pixels; the origin may be negative on a multi-monitor desktop. */
export interface ScreenRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A top-level window the agent can see. */
export interface DesktopWindow {
  app: string;
  title: string;
  /** Opaque platform handle (an HWND on Windows), used to focus or close it. */
  handle?: string;
  /** Window bounds in physical pixels, when the platform can report them. */
  bounds?: ScreenRectangle;
}

export interface PerformResult {
  ok: boolean;
  detail?: string;
}

/** Per-action controls supplied by the agent loop. */
export interface PerformOptions {
  /** Cooperative cancellation, checked before dispatch, while waiting, and between text chunks or repeated clicks. */
  signal?: AbortSignal | undefined;
  /**
   * The window the action was proposed against. Keyboard input depends on
   * focus, and a confirmation prompt (or a busy-start click in the control
   * window) can move focus while the loop waits, so surfaces with a window
   * focusing command restore this window before typing.
   */
  targetWindow?: DesktopWindow | undefined;
}

/** Runs an OS helper command. Injectable so adapters are testable without the OS. */
export interface CommandRunner {
  run(command: string, ...args: string[]): Promise<{ stdout: string; stderr: string }>;
}

/**
 * What one captured frame covers and how its pixels map back to the desktop.
 *
 * A frame is not the desktop. It may be downscaled to a byte budget, and it
 * may start at a negative origin when a monitor sits left of or above the
 * primary one. Everything here is in physical pixels, the same space as
 * accessibility bounds and pointer actions.
 */
export interface FrameGeometry {
  /** The physical desktop rectangle the frame covers, in physical pixels. */
  bounds: ScreenRectangle;
  /** The frame's pixel size, as encoded in the PNG. */
  frame: { width: number; height: number };
  /**
   * Physical pixels per frame pixel: the display DPI scale folded together
   * with any adapter downscale. It equals `bounds.width / frame.width` when
   * the frame covers the bounds exactly.
   */
  scale: number;
}

/** One frame of the screen and the geometry that maps it to the desktop. */
export interface ScreenFrame {
  png: Buffer;
  geometry: FrameGeometry;
}

/**
 * Everything the agent can do to a desktop, real or fake. The per-OS adapters
 * live behind this interface; the loop and the policy never touch an OS API.
 */
export interface DesktopSurface {
  frontWindow(): Promise<DesktopWindow | undefined>;
  listWindows(): Promise<DesktopWindow[]>;
  perform(action: DesktopAction, options?: PerformOptions): Promise<PerformResult>;
  /** One frame of the screen as PNG, downscaled by the adapter's budget. */
  capture(): Promise<Buffer>;
  /**
   * One frame plus the geometry that maps its pixels to the desktop. It is
   * optional so existing capture consumers keep working: a surface without it
   * can still be captured for the model, but a pixel fallback cannot trust
   * coordinates it cannot map back.
   */
  captureFrame?(): Promise<ScreenFrame>;
}

/**
 * Build geometry for a frame that covers `bounds` exactly, deriving the scale.
 * Throws on an empty frame or bounds: that is an adapter bug, not a refusal.
 */
export function frameGeometryOf(
  bounds: ScreenRectangle,
  frame: { width: number; height: number },
): FrameGeometry {
  if (frame.width <= 0 || frame.height <= 0) {
    throw new Error(`A frame must have a positive size, got ${frame.width}x${frame.height}`);
  }
  if (bounds.width <= 0 || bounds.height <= 0) {
    throw new Error(`Screen bounds must be positive, got ${bounds.width}x${bounds.height}`);
  }
  return {
    bounds: { ...bounds },
    frame: { ...frame },
    scale: bounds.width / frame.width,
  };
}

/**
 * Map a point in frame pixels to a physical desktop point.
 *
 * The mapping is an affine transform per axis:
 *
 *     screen.x = bounds.x + frame.x * scale
 *     screen.y = bounds.y + frame.y * scale
 *
 * `scale` is physical pixels per frame pixel, so it folds the display DPI
 * scale and any adapter downscale at once. `bounds` is the physical rectangle
 * the frame covers and may have a negative origin on a multi-monitor desktop;
 * y grows downward in both spaces. The result is not rounded: the caller
 * rounds once, at the end, so a point that maps exactly onto a node edge is
 * not pushed off it by intermediate rounding.
 */
export function framePointToScreen(
  point: { x: number; y: number },
  geometry: FrameGeometry,
): { x: number; y: number } {
  return {
    x: geometry.bounds.x + point.x * geometry.scale,
    y: geometry.bounds.y + point.y * geometry.scale,
  };
}

/** Map a rectangle in frame pixels to the physical desktop. */
export function frameRectangleToScreen(
  rectangle: ScreenRectangle,
  geometry: FrameGeometry,
): ScreenRectangle {
  const origin = framePointToScreen(rectangle, geometry);
  return {
    x: origin.x,
    y: origin.y,
    width: rectangle.width * geometry.scale,
    height: rectangle.height * geometry.scale,
  };
}

/**
 * Whether a window shares any physical-screen area with the captured frame. A
 * window with no reported bounds cannot be checked, so it counts as covered.
 * Rectangles are half-open, so a window that only touches a frame edge does
 * not overlap it.
 */
export function windowOverlapsFrame(window: DesktopWindow, geometry: FrameGeometry): boolean {
  const bounds = window.bounds;
  if (bounds === undefined) return true;
  const frame = geometry.bounds;
  return (
    bounds.x < frame.x + frame.width &&
    bounds.x + bounds.width > frame.x &&
    bounds.y < frame.y + frame.height &&
    bounds.y + bounds.height > frame.y
  );
}
