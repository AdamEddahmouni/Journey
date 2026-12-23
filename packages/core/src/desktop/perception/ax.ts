import type { DesktopWindow } from '../surface.js';

/**
 * One node of an accessibility tree in platform-neutral terms. The same shape
 * carries UI Automation (Windows), AX (macOS) and AT-SPI2 (Linux) output, so
 * grounding never depends on one operating system.
 */
export interface AxNode {
  /** The control type, such as "Window", "MenuBar", "Edit" or "Button". */
  role: string;
  /** The accessible name, what a person would call the control. */
  name: string;
  /** The control's current value, when it has one (an edit box's text, a slider's number). */
  value?: string;
  /** Bounds in physical pixels, relative to the screen origin. */
  bounds: { x: number; y: number; width: number; height: number };
  enabled: boolean;
  focused: boolean;
  /** True when the node exists but is scrolled or collapsed out of sight. */
  offscreen: boolean;
  /** The platform automation id, when the application publishes one. */
  automationId?: string;
  children: AxNode[];
}

/** One window's accessibility tree as captured at a moment in time. */
export interface AxSnapshot {
  /** The window the tree belongs to, in the same identity the surface uses. */
  window: DesktopWindow;
  /** Top-level nodes; usually one Window node with the rest beneath it. */
  nodes: AxNode[];
  /** Epoch milliseconds when the provider captured the tree. */
  capturedAt: number;
}

/**
 * A source of accessibility trees, one window at a time.
 *
 * `undefined` means the tree is unavailable - the provider timed out, hung, or
 * the application exposes nothing - and the caller must degrade to pixels. An
 * implementation must never block the loop: it resolves within its own timeout
 * or reports unavailability.
 */
export interface AxSource {
  axSnapshot(window: DesktopWindow): Promise<AxSnapshot | undefined>;
}
